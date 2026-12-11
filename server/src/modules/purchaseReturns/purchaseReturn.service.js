const mongoose = require("mongoose");

const Purchase = require("../purchases/models/purchase.model");
const Party = require("../parties/models/party.model");
const PartyLedger = require("../parties/models/partyLedger.model");
const Voucher = require("../vouchers/models/voucher.model");
const Unit = require("../units/models/unit.model");

const PurchaseReturn = require("./models/purchaseReturn.model");
const PurchaseReturnCounter = require("./models/purchaseReturnCounter.model");
const StockMovement = require("../inventory/models/stockMovement.model");

const { createStockMovement } = require("../inventory/inventory.service");
const {
  addQty,
  subQty,
  cmpQty,
  toMicroUnits,
  fromMicroUnits,
  isValidInternalQuantity,
  isValidQuantityForUnit,
  getUnitMaxDecimals,
} = require("../../utils/quantity");

const ApiError = require("../../utils/ApiError");

// Round currency values to two decimal places.
const roundMoney = (amount) =>
  Math.round((amount + Number.EPSILON) * 100) / 100;

// Escape special characters before using search text in a regular expression.
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Generate the next purchase return number.
const generatePurchaseReturnNumber = async (session) => {
  const counter = await PurchaseReturnCounter.findOneAndUpdate(
    { name: "purchase_return" },
    { $inc: { sequence: 1 } },
    {
      upsert: true,
      returnDocument: "after",
      setDefaultsOnInsert: true,
      session,
    },
  );

  return `PR-${String(counter.sequence).padStart(6, "0")}`;
};

// Get the total amount already allocated through posted payment vouchers.
const getPurchaseAllocatedAmount = async (purchaseId, supplierId, session) => {
  const result = await Voucher.aggregate([
    {
      $match: {
        voucherType: "payment",
        party: supplierId,
        status: "posted",
      },
    },
    { $unwind: "$allocations" },
    {
      $match: {
        "allocations.documentType": "purchase",
        "allocations.documentId": purchaseId,
      },
    },
    {
      $group: {
        _id: null,
        totalAllocated: {
          $sum: "$allocations.allocatedAmount",
        },
      },
    },
  ]).session(session);

  return roundMoney(result[0]?.totalAllocated || 0);
};

// Calculate a proportional amount for a returned quantity.
// The final return receives the exact remaining original amount.
const calculateReturnAmount = ({
  originalAmount,
  returnedQuantity,
  originalQuantity,
  alreadyReturnedAmount,
  isFinalReturn,
}) => {
  if (isFinalReturn) {
    return roundMoney(originalAmount - alreadyReturnedAmount);
  }

  return roundMoney((originalAmount * returnedQuantity) / originalQuantity);
};

// Create a purchase return.
const createPurchaseReturn = async ({
  purchaseId,
  returnDate,
  items,
  reason = "",
  notes = "",
  performedBy,
}) => {
  const session = await mongoose.startSession();

  try {
    let createdPurchaseReturn;

    await session.withTransaction(async () => {
      // 1. Find the original purchase.
      const purchase = await Purchase.findById(purchaseId).session(session);

      if (!purchase) {
        throw new ApiError(404, "Purchase not found.");
      }

      if (purchase.status !== "received") {
        throw new ApiError(
          409,
          "Purchase Return can only be created for a received purchase.",
        );
      }

      // 2. Find the supplier.
      const supplier = await Party.findById(purchase.supplier).session(session);

      if (!supplier) {
        throw new ApiError(404, "Purchase supplier not found.");
      }

      // 3. Prevent duplicate purchase item IDs in one return request.
      const requestedItemIds = items.map((item) =>
        item.purchaseItemId.toString(),
      );

      if (new Set(requestedItemIds).size !== requestedItemIds.length) {
        throw new ApiError(
          400,
          "A purchase item cannot appear more than once in the same return.",
        );
      }

      // 4. Load all previously posted returns for this purchase.
      const previousReturns = await PurchaseReturn.find({
        purchase: purchase._id,
        status: "posted",
      }).session(session);

      // Track previously returned quantities and amounts per purchase item.
      const previousItemReturns = new Map();

      for (const previousReturn of previousReturns) {
        for (const returnedItem of previousReturn.items) {
          const itemId = returnedItem.purchaseItemId.toString();

          if (!previousItemReturns.has(itemId)) {
            previousItemReturns.set(itemId, {
              quantity: 0,
              discountAmount: 0,
              taxableAmount: 0,
              cgstAmount: 0,
              sgstAmount: 0,
              igstAmount: 0,
              taxAmount: 0,
              totalAmount: 0,
            });
          }

          const previous = previousItemReturns.get(itemId);

          previous.quantity = addQty(
            previous.quantity,
            Number(returnedItem.quantity) || 0,
          );
          previous.discountAmount += returnedItem.discountAmount || 0;
          previous.taxableAmount += returnedItem.taxableAmount || 0;
          previous.cgstAmount += returnedItem.cgstAmount || 0;
          previous.sgstAmount += returnedItem.sgstAmount || 0;
          previous.igstAmount += returnedItem.igstAmount || 0;
          previous.taxAmount += returnedItem.taxAmount || 0;
          previous.totalAmount += returnedItem.totalAmount || 0;
        }
      }

      // 5. Calculate return amounts using original purchase snapshots.
      const unitIds = [
        ...new Set(purchase.items.map((item) => item.unit).filter(Boolean)),
      ];
      const unitDocs = await Unit.find({ _id: { $in: unitIds } })
        .select("name symbol normalizedSymbol maxDecimals")
        .session(session)
        .lean();
      const unitsById = new Map(unitDocs.map((u) => [u._id.toString(), u]));

      const returnItems = [];

      for (const requestedItem of items) {
        const originalItem = purchase.items.find(
          (item) =>
            item._id.toString() === requestedItem.purchaseItemId.toString(),
        );

        if (!originalItem) {
          throw new ApiError(
            400,
            "One or more returned items do not belong to this purchase.",
          );
        }

        const originalQuantity = fromMicroUnits(
          toMicroUnits(originalItem.quantity),
        );

        const previous = previousItemReturns.get(
          originalItem._id.toString(),
        ) || {
          quantity: 0,
          discountAmount: 0,
          taxableAmount: 0,
          cgstAmount: 0,
          sgstAmount: 0,
          igstAmount: 0,
          taxAmount: 0,
          totalAmount: 0,
        };

        const remainingQuantity = subQty(originalQuantity, previous.quantity);

        if (cmpQty(remainingQuantity, 0) <= 0) {
          throw new ApiError(
            409,
            `All purchased quantity for ${originalItem.productName} has already been returned.`,
          );
        }

        if (!isValidInternalQuantity(requestedItem.quantity)) {
          throw new ApiError(
            400,
            `Invalid return quantity for ${originalItem.productName}.`,
          );
        }

        const returnQuantity = fromMicroUnits(
          toMicroUnits(requestedItem.quantity),
        );

        const unitDoc = unitsById.get(originalItem.unit?.toString()) || {
          symbol: originalItem.unitSymbol,
        };

        if (!isValidQuantityForUnit(returnQuantity, unitDoc)) {
          const maxDecimals = getUnitMaxDecimals(unitDoc);
          throw new ApiError(
            400,
            maxDecimals === 0
              ? `Quantity must be a whole number for unit "${unitDoc.symbol || originalItem.unitSymbol || "pcs"}" (${originalItem.productName}).`
              : `Quantity cannot have more than ${maxDecimals} decimal places for ${originalItem.productName}.`,
          );
        }

        if (cmpQty(returnQuantity, remainingQuantity) > 0) {
          throw new ApiError(
            409,
            `Cannot return ${returnQuantity} units of ${originalItem.productName}. Remaining returnable quantity: ${remainingQuantity}.`,
          );
        }

        const isFinalReturn = cmpQty(returnQuantity, remainingQuantity) === 0;

        // Reverse the original discount and taxable amount proportionally.
        const discountAmount = calculateReturnAmount({
          originalAmount: originalItem.discountAmount || 0,
          returnedQuantity: returnQuantity,
          originalQuantity,
          alreadyReturnedAmount: previous.discountAmount,
          isFinalReturn,
        });

        const taxableAmount = calculateReturnAmount({
          originalAmount: originalItem.taxableAmount,
          returnedQuantity: returnQuantity,
          originalQuantity,
          alreadyReturnedAmount: previous.taxableAmount,
          isFinalReturn,
        });

        // Original GST component amounts.
        // Older purchases may only have a combined taxAmount.
        const originalCGST = originalItem.cgstAmount || 0;
        const originalSGST = originalItem.sgstAmount || 0;
        const originalIGST = originalItem.igstAmount || 0;

        const hasGSTComponents =
          originalCGST > 0 || originalSGST > 0 || originalIGST > 0;

        let cgstAmount = 0;
        let sgstAmount = 0;
        let igstAmount = 0;
        let taxAmount = 0;

        if (hasGSTComponents) {
          // Calculate each GST component independently.
          cgstAmount = calculateReturnAmount({
            originalAmount: originalCGST,
            returnedQuantity: returnQuantity,
            originalQuantity,
            alreadyReturnedAmount: previous.cgstAmount,
            isFinalReturn,
          });

          sgstAmount = calculateReturnAmount({
            originalAmount: originalSGST,
            returnedQuantity: returnQuantity,
            originalQuantity,
            alreadyReturnedAmount: previous.sgstAmount,
            isFinalReturn,
          });

          igstAmount = calculateReturnAmount({
            originalAmount: originalIGST,
            returnedQuantity: returnQuantity,
            originalQuantity,
            alreadyReturnedAmount: previous.igstAmount,
            isFinalReturn,
          });

          taxAmount = roundMoney(cgstAmount + sgstAmount + igstAmount);
        } else {
          // Backward compatibility for old purchases that only stored
          // the combined GST amount.
          taxAmount = calculateReturnAmount({
            originalAmount: originalItem.taxAmount || 0,
            returnedQuantity: returnQuantity,
            originalQuantity,
            alreadyReturnedAmount: previous.taxAmount,
            isFinalReturn,
          });
        }

        // Preserve the exact original item total.
        const totalAmount = calculateReturnAmount({
          originalAmount: originalItem.totalAmount,
          returnedQuantity: returnQuantity,
          originalQuantity,
          alreadyReturnedAmount: previous.totalAmount,
          isFinalReturn,
        });

        // Ensure the returned item totals remain internally consistent.
        if (
          Math.abs(roundMoney(taxableAmount + taxAmount) - totalAmount) > 0.01
        ) {
          throw new ApiError(
            409,
            `GST or total amount mismatch found for ${originalItem.productName}. Review the original purchase before returning this item.`,
          );
        }

        returnItems.push({
          purchaseItemId: originalItem._id,
          product: originalItem.product,
          productName: originalItem.productName,
          sku: originalItem.sku,
          hsnCode: originalItem.hsnCode || "",

          unit: originalItem.unit,
          unitName: originalItem.unitName,
          unitSymbol: originalItem.unitSymbol,

          quantity: returnQuantity,
          unitPrice: originalItem.unitPrice,
          discountAmount,

          gstRate: originalItem.gstRate || 0,
          cgstRate: originalItem.cgstRate || 0,
          sgstRate: originalItem.sgstRate || 0,
          igstRate: originalItem.igstRate || 0,

          taxableAmount,

          cgstAmount,
          sgstAmount,
          igstAmount,

          taxAmount,
          totalAmount,

          // This will be replaced with the actual stock movement cost.
          stockUnitCost: originalItem.unitPrice,

          inputTaxCreditEligible: originalItem.inputTaxCreditEligible ?? true,
        });
      }

      // 6. Calculate purchase return totals.
      const subtotal = roundMoney(
        returnItems.reduce(
          (total, item) => total + item.quantity * item.unitPrice,
          0,
        ),
      );

      const discountTotal = roundMoney(
        returnItems.reduce((total, item) => total + item.discountAmount, 0),
      );

      const taxableAmount = roundMoney(
        returnItems.reduce((total, item) => total + item.taxableAmount, 0),
      );

      const totalCGST = roundMoney(
        returnItems.reduce((total, item) => total + item.cgstAmount, 0),
      );

      const totalSGST = roundMoney(
        returnItems.reduce((total, item) => total + item.sgstAmount, 0),
      );

      const totalIGST = roundMoney(
        returnItems.reduce((total, item) => total + item.igstAmount, 0),
      );

      const taxTotal = roundMoney(
        returnItems.reduce((total, item) => total + item.taxAmount, 0),
      );

      const grandTotal = roundMoney(
        returnItems.reduce((total, item) => total + item.totalAmount, 0),
      );

      // 7. Find payments already allocated against the original purchase.
      const alreadyPaid = await getPurchaseAllocatedAmount(
        purchase._id,
        supplier._id,
        session,
      );

      // 8. Calculate payable reductions from earlier posted returns.
      const previousPayableReduction = roundMoney(
        previousReturns.reduce(
          (total, previousReturn) => total + previousReturn.payableReduction,
          0,
        ),
      );

      // 9. Determine the remaining payable amount for this purchase.
      const outstandingAmount = roundMoney(
        purchase.grandTotal - alreadyPaid - previousPayableReduction,
      );

      if (outstandingAmount < -0.01) {
        throw new ApiError(
          409,
          "Purchase payments and returns exceed the original purchase amount.",
        );
      }

      const payableReduction = roundMoney(
        Math.min(grandTotal, Math.max(0, outstandingAmount)),
      );

      // Any excess return value becomes supplier credit.
      const supplierCredit = roundMoney(grandTotal - payableReduction);

      // 10. Generate the return number.
      const returnNumber = await generatePurchaseReturnNumber(session);

      // 11. Create the return document.
      const [purchaseReturn] = await PurchaseReturn.create(
        [
          {
            returnNumber,

            purchase: purchase._id,
            purchaseNumber: purchase.purchaseNumber,

            supplier: supplier._id,
            supplierName: purchase.supplierName,
            supplierGSTIN: purchase.supplierGSTIN,
            supplierInvoiceNumber: purchase.supplierInvoiceNumber,

            returnDate: returnDate ? new Date(returnDate) : new Date(),

            taxType: purchase.taxType,

            items: returnItems,

            subtotal,
            discountTotal,
            taxableAmount,

            totalCGST,
            totalSGST,
            totalIGST,

            taxTotal,
            grandTotal,

            payableReduction,
            supplierCredit,

            reason,
            notes,
            createdBy: performedBy,
          },
        ],
        { session },
      );

      // 12. Reduce stock for every returned item.
      for (const returnedItem of purchaseReturn.items) {
        const { movement } = await createStockMovement({
          productId: returnedItem.product,
          type: "purchase_return",
          quantity: returnedItem.quantity,
          unitCost: returnedItem.unitPrice,
          note: `Purchase Return: ${purchaseReturn.returnNumber}`,
          performedBy,
          referenceId: purchaseReturn._id,
          session,
        });

        // Store the actual weighted-average cost removed from stock.
        returnedItem.stockUnitCost = movement.unitCost;
      }

      await purchaseReturn.save({ session });

      // 13. Update supplier balances.
      const availablePayable = roundMoney(supplier.payableBalance);

      if (availablePayable < payableReduction) {
        throw new ApiError(
          409,
          "Supplier payable balance is insufficient for this purchase return.",
        );
      }

      if (payableReduction > 0) {
        supplier.payableBalance = roundMoney(
          availablePayable - payableReduction,
        );
      }

      if (supplierCredit > 0) {
        supplier.receivableBalance = roundMoney(
          supplier.receivableBalance + supplierCredit,
        );
      }

      await supplier.save({ session });

      // 14. Create supplier ledger entries.
      const ledgerEntries = [];

      if (payableReduction > 0) {
        ledgerEntries.push({
          party: supplier._id,
          transactionType: "purchase_return",
          balanceType: "payable",
          direction: "decrease",
          amount: payableReduction,
          referenceType: "purchase_return",
          referenceId: purchaseReturn._id,
          note: `Purchase Return: ${purchaseReturn.returnNumber}`,
          transactionDate: purchaseReturn.returnDate,
          performedBy,
        });
      }

      if (supplierCredit > 0) {
        ledgerEntries.push({
          party: supplier._id,
          transactionType: "purchase_return",
          balanceType: "receivable",
          direction: "increase",
          amount: supplierCredit,
          referenceType: "purchase_return",
          referenceId: purchaseReturn._id,
          note: `Supplier credit from Purchase Return: ${purchaseReturn.returnNumber}`,
          transactionDate: purchaseReturn.returnDate,
          performedBy,
        });
      }

      if (ledgerEntries.length > 0) {
        await PartyLedger.create(ledgerEntries, {
          session,
          ordered: true,
        });
      }

      createdPurchaseReturn = purchaseReturn;
    });

    return createdPurchaseReturn;
  } finally {
    await session.endSession();
  }
};

// Get purchase returns with filters and pagination.
const getPurchaseReturns = async ({
  page = 1,
  limit = 20,
  purchase,
  supplier,
  status,
  search,
  startDate,
  endDate,
}) => {
  const filter = {};

  if (purchase) filter.purchase = purchase;
  if (supplier) filter.supplier = supplier;
  if (status) filter.status = status;

  if (startDate || endDate) {
    filter.returnDate = {};

    if (startDate) {
      filter.returnDate.$gte = new Date(startDate);
    }

    if (endDate) {
      filter.returnDate.$lte = new Date(endDate);
    }
  }

  if (search) {
    const searchRegex = new RegExp(escapeRegex(search), "i");

    filter.$or = [
      { returnNumber: searchRegex },
      { purchaseNumber: searchRegex },
      { supplierName: searchRegex },
      { supplierInvoiceNumber: searchRegex },
    ];
  }

  const skip = (page - 1) * limit;

  const [purchaseReturns, total] = await Promise.all([
    PurchaseReturn.find(filter)
      .sort({ returnDate: -1, createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit),

    PurchaseReturn.countDocuments(filter),
  ]);

  return {
    purchaseReturns,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
};

// Get one purchase return by ID.
const getPurchaseReturnById = async (returnId) => {
  const purchaseReturn = await PurchaseReturn.findById(returnId);

  if (!purchaseReturn) {
    throw new ApiError(404, "Purchase Return not found.");
  }

  return purchaseReturn;
};

// Cancel a posted purchase return.
const cancelPurchaseReturn = async ({ returnId, reason, performedBy }) => {
  const session = await mongoose.startSession();

  try {
    let cancelledPurchaseReturn;

    await session.withTransaction(async () => {
      const purchaseReturn =
        await PurchaseReturn.findById(returnId).session(session);

      if (!purchaseReturn) {
        throw new ApiError(404, "Purchase Return not found.");
      }

      if (purchaseReturn.status !== "posted") {
        throw new ApiError(409, "Purchase Return is already cancelled.");
      }

      const purchase = await Purchase.findById(purchaseReturn.purchase).session(
        session,
      );

      if (!purchase || purchase.status !== "received") {
        throw new ApiError(
          409,
          "The original purchase must still be received to cancel this return.",
        );
      }

      const supplier = await Party.findById(purchaseReturn.supplier).session(
        session,
      );

      if (!supplier) {
        throw new ApiError(404, "Purchase supplier not found.");
      }

      // Prevent cancellation from consuming later supplier credits.
      if (purchaseReturn.supplierCredit > 0) {
        // Check for later supplier advances or restored advance credits.
        const laterSupplierAdvance = await Voucher.findOne({
          voucherType: "payment",
          party: purchaseReturn.supplier,
          status: "posted",
          $or: [
            {
              unallocatedAmount: { $gt: 0 },
              createdAt: { $gt: purchaseReturn.createdAt },
            },
            {
              unallocatedAmount: { $gt: 0 },
              allocationHistory: {
                $elemMatch: {
                  action: "reversed",
                  performedAt: { $gt: purchaseReturn.createdAt },
                },
              },
            },
          ],
        })
          .session(session)
          .lean();

        // A later Purchase Return may have generated additional supplier credit.
        const laterReturnCredit = await PurchaseReturn.findOne({
          _id: { $ne: purchaseReturn._id },
          supplier: purchaseReturn.supplier,
          status: "posted",
          supplierCredit: { $gt: 0 },
          createdAt: { $gt: purchaseReturn.createdAt },
        })
          .session(session)
          .lean();

        if (laterSupplierAdvance || laterReturnCredit) {
          throw new ApiError(
            409,
            "This Purchase Return cannot be cancelled while later supplier credits or advance adjustments exist. Reverse the later transactions first.",
          );
        }
      }

      // Verify original stock movements before restoring returned stock.
      const returnedQuantities = new Map();

      for (const item of purchaseReturn.items) {
        const productId = item.product.toString();

        const currentQuantity = returnedQuantities.get(productId) || 0;

        returnedQuantities.set(
          productId,
          addQty(currentQuantity, item.quantity),
        );
      }

      for (const [productId, returnedQuantity] of returnedQuantities) {
        const originalMovements = await StockMovement.find({
          product: productId,
          type: "purchase_return",
          direction: "out",
          referenceType: "purchase_return",
          referenceId: purchaseReturn._id,
        })
          .session(session)
          .lean();

        if (originalMovements.length === 0) {
          throw new ApiError(
            409,
            `Original stock movement not found for product ${productId}.`,
          );
        }

        const originalQuantity = originalMovements.reduce(
          (total, movement) => addQty(total, movement.quantity),
          0,
        );

        if (cmpQty(originalQuantity, returnedQuantity) !== 0) {
          throw new ApiError(
            409,
            `Original stock movement quantity does not match Purchase Return for product ${productId}.`,
          );
        }
      }

      // Restore returned stock using the exact cost removed originally.
      for (const returnedItem of purchaseReturn.items) {
        await createStockMovement({
          productId: returnedItem.product,
          type: "purchase_return_cancel",
          quantity: returnedItem.quantity,
          unitCost: returnedItem.stockUnitCost,
          note: `Purchase Return Cancelled: ${purchaseReturn.returnNumber}`,
          performedBy,
          referenceId: purchaseReturn._id,
          session,
        });
      }

      // A supplier credit must still exist before it can be reversed.
      const availableCredit = roundMoney(supplier.receivableBalance);

      if (availableCredit < purchaseReturn.supplierCredit) {
        throw new ApiError(
          409,
          "Supplier credit has already been used or adjusted. This Purchase Return cannot be cancelled.",
        );
      }

      // Reverse the original supplier balance changes.
      supplier.payableBalance = roundMoney(
        supplier.payableBalance + purchaseReturn.payableReduction,
      );

      supplier.receivableBalance = roundMoney(
        availableCredit - purchaseReturn.supplierCredit,
      );

      await supplier.save({ session });

      const cancellationDate = new Date();

      // Create reversing supplier ledger entries.
      const ledgerEntries = [];

      if (purchaseReturn.payableReduction > 0) {
        ledgerEntries.push({
          party: supplier._id,
          transactionType: "purchase_return",
          balanceType: "payable",
          direction: "increase",
          amount: purchaseReturn.payableReduction,
          referenceType: "purchase_return",
          referenceId: purchaseReturn._id,
          note: `Cancellation of Purchase Return: ${purchaseReturn.returnNumber}`,
          transactionDate: cancellationDate,
          performedBy,
        });
      }

      if (purchaseReturn.supplierCredit > 0) {
        ledgerEntries.push({
          party: supplier._id,
          transactionType: "purchase_return",
          balanceType: "receivable",
          direction: "decrease",
          amount: purchaseReturn.supplierCredit,
          referenceType: "purchase_return",
          referenceId: purchaseReturn._id,
          note: `Reversal of supplier credit from Purchase Return: ${purchaseReturn.returnNumber}`,
          transactionDate: cancellationDate,
          performedBy,
        });
      }

      if (ledgerEntries.length > 0) {
        await PartyLedger.create(ledgerEntries, {
          session,
          ordered: true,
        });
      }

      // Mark the return as cancelled.
      purchaseReturn.status = "cancelled";
      purchaseReturn.cancelledAt = cancellationDate;
      purchaseReturn.cancellationReason = reason;
      purchaseReturn.cancelledBy = performedBy;

      await purchaseReturn.save({ session });

      cancelledPurchaseReturn = purchaseReturn;
    });

    return cancelledPurchaseReturn;
  } finally {
    await session.endSession();
  }
};

module.exports = {
  createPurchaseReturn,
  getPurchaseReturns,
  getPurchaseReturnById,
  cancelPurchaseReturn,
};
