const mongoose = require("mongoose");

const Party = require("../parties/models/party.model");
const PartyLedger = require("../parties/models/partyLedger.model");
const Product = require("../products/models/product.model");
const Purchase = require("./models/purchase.model");
const PurchaseCounter = require("./models/purchaseCounter.model");
const PurchaseReturn = require("../purchaseReturns/models/purchaseReturn.model");
const Voucher = require("../vouchers/models/voucher.model");
const StockMovement = require("../inventory/models/stockMovement.model");

const { createStockMovement } = require("../inventory/inventory.service");
const {
  addQty,
  cmpQty,
  isValidNewQuantity,
  assertValidQuantityForUnit,
} = require("../../utils/quantity");

const ApiError = require("../../utils/ApiError");

// Round currency values to two decimal places.
const roundMoney = (amount) => {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
};

// Generate the next purchase number.
const generatePurchaseNumber = async (session) => {
  const counter = await PurchaseCounter.findOneAndUpdate(
    { _id: "purchase" },
    { $inc: { sequence: 1 } },
    {
      returnDocument: "after",
      upsert: true,
      setDefaultsOnInsert: true,
      session,
    },
  );

  return `PUR-${String(counter.sequence).padStart(6, "0")}`;
};

// Create a draft purchase.
const createPurchase = async ({
  supplierId,
  supplierInvoiceNumber = "",
  supplierInvoiceDate,
  purchaseDate,
  taxType,
  items,
  additionalCosts = [],
  notes = "",
  createdBy,
}) => {
  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      // 1. Verify supplier.
      const supplier = await Party.findOne({
        _id: supplierId,
        isActive: true,
        type: { $in: ["supplier", "both"] },
      }).session(session);

      if (!supplier) {
        throw new ApiError(
          404,
          "Supplier not found, inactive, or not registered as a supplier.",
        );
      }

      // 2. Prepare purchase items and calculate totals.
      const purchaseItems = [];

      let subtotal = 0;
      let discountTotal = 0;
      let taxableAmount = 0;

      let totalCGST = 0;
      let totalSGST = 0;
      let totalIGST = 0;

      let taxTotal = 0;
      let grandTotal = 0;

      for (const item of items) {
        if (!isValidNewQuantity(item.quantity)) {
          throw new ApiError(
            400,
            "Quantity must be a valid positive number with at most 2 decimal places.",
          );
        }

        // Find an active product and its active unit.
        const product = await Product.findOne({
          _id: item.product,
          isActive: true,
        })
          .populate({
            path: "unit",
            match: { isActive: true },
            select: "name symbol normalizedSymbol maxDecimals",
          })
          .session(session);

        if (!product) {
          throw new ApiError(
            404,
            `Product not found or inactive: ${item.product}`,
          );
        }

        if (!product.unit) {
          throw new ApiError(
            400,
            `The unit for product "${product.name}" is missing or inactive.`,
          );
        }

        assertValidQuantityForUnit(item.quantity, product.unit, {
          label: "Quantity",
        });

        // Calculate item subtotal and discount.
        const itemSubtotal = roundMoney(item.quantity * item.unitPrice);

        const itemDiscount = roundMoney(item.discountAmount ?? 0);

        if (itemDiscount > itemSubtotal) {
          throw new ApiError(
            400,
            `Discount cannot exceed the item amount for "${product.name}".`,
          );
        }

        const itemTaxableAmount = roundMoney(itemSubtotal - itemDiscount);

        // Use supplier invoice values when provided.
        // Otherwise, use product defaults.
        const gstRate = item.gstRate ?? product.gstRate ?? 0;
        const hsnCode = item.hsnCode ?? product.hsnCode ?? "";

        // Validate GST treatment.
        if (taxType === "not_applicable" && gstRate > 0) {
          throw new ApiError(
            400,
            `GST rate is ${gstRate}% for "${product.name}". Tax type cannot be not_applicable.`,
          );
        }

        // Calculate GST component rates.
        let cgstRate = 0;
        let sgstRate = 0;
        let igstRate = 0;

        if (taxType === "intra_state") {
          cgstRate = gstRate / 2;
          sgstRate = gstRate / 2;
        } else if (taxType === "inter_state") {
          igstRate = gstRate;
        }

        // Calculate expected GST component amounts.
        const expectedCGST = roundMoney((itemTaxableAmount * cgstRate) / 100);

        const expectedSGST = roundMoney((itemTaxableAmount * sgstRate) / 100);

        const expectedIGST = roundMoney((itemTaxableAmount * igstRate) / 100);

        // Verify supplier-entered tax amounts.
        const verifyTaxAmount = (actual, expected, componentName) => {
          if (
            actual !== undefined &&
            Math.abs(roundMoney(actual) - expected) > 0.01
          ) {
            throw new ApiError(
              400,
              `${componentName} amount for "${product.name}" does not match the GST calculation. Expected approximately ${expected}.`,
            );
          }

          return actual === undefined ? expected : roundMoney(actual);
        };

        const cgstAmount = verifyTaxAmount(
          item.cgstAmount,
          expectedCGST,
          "CGST",
        );

        const sgstAmount = verifyTaxAmount(
          item.sgstAmount,
          expectedSGST,
          "SGST",
        );

        const igstAmount = verifyTaxAmount(
          item.igstAmount,
          expectedIGST,
          "IGST",
        );

        // Calculate total tax from component amounts.
        const itemTaxAmount = roundMoney(cgstAmount + sgstAmount + igstAmount);

        const itemTotal = roundMoney(itemTaxableAmount + itemTaxAmount);

        // Save product, unit and GST snapshots.
        purchaseItems.push({
          product: product._id,
          productName: product.name,
          sku: product.sku,
          hsnCode,

          unit: product.unit._id,
          unitName: product.unit.name,
          unitSymbol: product.unit.symbol,

          quantity: item.quantity,
          unitPrice: item.unitPrice,
          discountAmount: itemDiscount,

          gstRate,
          cgstRate,
          sgstRate,
          igstRate,

          taxableAmount: itemTaxableAmount,

          cgstAmount,
          sgstAmount,
          igstAmount,

          inputTaxCreditEligible: item.inputTaxCreditEligible ?? true,

          taxAmount: itemTaxAmount,
          totalAmount: itemTotal,
        });

        // Accumulate purchase totals.
        subtotal += itemSubtotal;
        discountTotal += itemDiscount;
        taxableAmount += itemTaxableAmount;

        totalCGST += cgstAmount;
        totalSGST += sgstAmount;
        totalIGST += igstAmount;

        taxTotal += itemTaxAmount;
        grandTotal += itemTotal;
      }

      // Round final totals.
      subtotal = roundMoney(subtotal);
      discountTotal = roundMoney(discountTotal);
      taxableAmount = roundMoney(taxableAmount);

      // Calculate total directly attributable purchase costs.
      const normalizedAdditionalCosts = additionalCosts.map((cost) => ({
        name: cost.name,
        amount: roundMoney(cost.amount),
      }));

      const additionalCostTotal = roundMoney(
        normalizedAdditionalCosts.reduce(
          (total, cost) => total + cost.amount,
          0,
        ),
      );

      // Allocate additional costs proportionally using item taxable values.
      // Largest-remainder allocation ensures the allocated amounts
      // add up exactly to the additional cost total.
      if (additionalCostTotal > 0) {
        const eligibleItems = purchaseItems
          .map((item, index) => ({ item, index }))
          .filter(({ item }) => item.taxableAmount > 0);

        if (eligibleItems.length === 0 || taxableAmount <= 0) {
          throw new ApiError(
            400,
            "Additional costs cannot be allocated because the purchase has no taxable item value.",
          );
        }

        const totalCostCents = Math.round(additionalCostTotal * 100);

        const allocations = eligibleItems.map(({ item, index }) => {
          const exactCents =
            (totalCostCents * item.taxableAmount) / taxableAmount;

          const allocatedCents = Math.floor(exactCents);

          return {
            index,
            allocatedCents,
            remainder: exactCents - allocatedCents,
          };
        });

        let remainingCents =
          totalCostCents -
          allocations.reduce(
            (total, allocation) => total + allocation.allocatedCents,
            0,
          );

        // Distribute remaining cents to the largest fractional remainders.
        const remainderOrder = [...allocations].sort(
          (a, b) => b.remainder - a.remainder,
        );

        for (let i = 0; i < remainingCents; i++) {
          remainderOrder[i].allocatedCents += 1;
        }

        // Save allocations in their original purchase item positions.
        for (const allocation of allocations) {
          purchaseItems[allocation.index].additionalCostAllocated =
            allocation.allocatedCents / 100;
        }
      }

      totalCGST = roundMoney(totalCGST);
      totalSGST = roundMoney(totalSGST);
      totalIGST = roundMoney(totalIGST);

      taxTotal = roundMoney(totalCGST + totalSGST + totalIGST);

      grandTotal = roundMoney(taxableAmount + taxTotal);

      // 3. Generate purchase number.
      const purchaseNumber = await generatePurchaseNumber(session);

      // 4. Create the purchase document.
      const [purchase] = await Purchase.create(
        [
          {
            purchaseNumber,

            supplier: supplier._id,
            supplierName: supplier.name,
            supplierGSTIN: supplier.gstin,

            supplierInvoiceNumber,

            supplierInvoiceDate: supplierInvoiceDate
              ? new Date(supplierInvoiceDate)
              : undefined,

            purchaseDate: purchaseDate ? new Date(purchaseDate) : new Date(),

            taxType,

            items: purchaseItems,

            subtotal,
            discountTotal,
            additionalCosts: normalizedAdditionalCosts,
            additionalCostTotal,
            taxableAmount,

            totalCGST,
            totalSGST,
            totalIGST,

            taxTotal,
            grandTotal,

            notes,
            status: "draft",
            createdBy,
          },
        ],
        { session },
      );

      result = purchase;
    });

    return result;
  } catch (error) {
    // Handle duplicate purchase numbers.
    if (error.code === 11000 && error.keyPattern?.purchaseNumber) {
      throw new ApiError(409, "Purchase number already exists. Please retry.");
    }

    throw error;
  } finally {
    await session.endSession();
  }
};

// Receive a draft purchase and update stock and supplier balance.
const receivePurchase = async ({ purchaseId, performedBy }) => {
  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      // 1. Find the purchase.
      const purchase = await Purchase.findById(purchaseId).session(session);

      if (!purchase) {
        throw new ApiError(404, "Purchase not found.");
      }

      // 2. Only draft purchases can be received.
      if (purchase.status !== "draft") {
        throw new ApiError(
          400,
          `Only draft purchases can be received. Current status: ${purchase.status}.`,
        );
      }

      // 3. Verify the supplier.
      const supplier = await Party.findOne({
        _id: purchase.supplier,
        isActive: true,
        type: { $in: ["supplier", "both"] },
      }).session(session);

      if (!supplier) {
        throw new ApiError(
          404,
          "Supplier not found, inactive, or not registered as a supplier.",
        );
      }

      // 4. Create stock movements using the actual inventory cost.
      for (const item of purchase.items) {
        // Recoverable GST is excluded from inventory cost.
        // Non-recoverable GST is included.
        const inputTaxCreditEligible = item.inputTaxCreditEligible ?? true;

        const nonRecoverableTax = inputTaxCreditEligible ? 0 : item.taxAmount;

        // Discount is already deducted in taxableAmount.
        // Allocated additional costs are included in inventory cost.
        const additionalCostAllocated = item.additionalCostAllocated ?? 0;

        const totalInventoryCost = roundMoney(
          item.taxableAmount + nonRecoverableTax + additionalCostAllocated,
        );

        const unitCost = roundMoney(totalInventoryCost / item.quantity);

        await createStockMovement({
          productId: item.product,
          type: "purchase",
          quantity: item.quantity,
          unitCost,
          note: `Purchase received: ${purchase.purchaseNumber}`,
          performedBy,
          referenceId: purchase._id,
          session,
        });
      }

      // 5. Record the actual purchase receiving time.
      const receivedAt = new Date();

      // 6. Increase the supplier's payable balance.
      const purchaseAmount = roundMoney(purchase.grandTotal);

      if (purchaseAmount > 0) {
        supplier.payableBalance = roundMoney(
          supplier.payableBalance + purchaseAmount,
        );

        await supplier.save({ session });

        // 7. Create the supplier ledger entry.
        await PartyLedger.create(
          [
            {
              party: supplier._id,
              transactionType: "purchase",
              balanceType: "payable",
              direction: "increase",
              amount: purchaseAmount,
              referenceType: "purchase",
              referenceId: purchase._id,
              note: `Purchase ${purchase.purchaseNumber} received.`,
              transactionDate: receivedAt,
              performedBy,
            },
          ],
          { session },
        );
      }

      // 8. Change purchase status only if it is still a draft.
      const receivedPurchase = await Purchase.findOneAndUpdate(
        {
          _id: purchase._id,
          status: "draft",
        },
        {
          $set: {
            status: "received",
            receivedAt,
          },
        },
        {
          returnDocument: "after",
          runValidators: true,
          session,
        },
      );

      if (!receivedPurchase) {
        throw new ApiError(
          409,
          "Purchase could not be received. Its status may have changed.",
        );
      }

      result = receivedPurchase;
    });

    return result;
  } finally {
    await session.endSession();
  }
};

// Cancel a draft or received purchase.
const cancelPurchase = async ({ purchaseId, reason = "", performedBy }) => {
  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      // 1. Find the purchase.
      const purchase = await Purchase.findById(purchaseId).session(session);

      if (!purchase) {
        throw new ApiError(404, "Purchase not found.");
      }

      // 2. Prevent duplicate cancellation.
      if (purchase.status === "cancelled") {
        throw new ApiError(400, "Purchase is already cancelled.");
      }

      if (!["draft", "received"].includes(purchase.status)) {
        throw new ApiError(400, "This purchase cannot be cancelled.");
      }

      // 3. Record the actual cancellation time.
      const cancelledAt = new Date();

      // 4. Reverse stock and supplier balance only for received purchases.
      if (purchase.status === "received") {
        const supplier = await Party.findById(purchase.supplier).session(
          session,
        );

        if (!supplier) {
          throw new ApiError(404, "Purchase supplier not found.");
        }

        // Prevent cancellation while posted Purchase Returns exist.
        const postedPurchaseReturn = await PurchaseReturn.findOne({
          purchase: purchase._id,
          status: "posted",
        })
          .session(session)
          .lean();

        if (postedPurchaseReturn) {
          throw new ApiError(
            409,
            `Purchase cannot be cancelled because it has a posted Purchase Return (${postedPurchaseReturn.returnNumber}). Cancel the Purchase Return first.`,
          );
        }

        const purchaseAmount = roundMoney(purchase.grandTotal);

        // Check for subsequent payable-decreasing adjustments.
        const subsequentAdjustment = await PartyLedger.findOne({
          party: supplier._id,
          transactionType: "adjustment",
          balanceType: "payable",
          direction: "decrease",
          createdAt: { $gte: purchase.receivedAt },
        }).session(session);

        // Check for legacy payments that were not created through vouchers.
        const subsequentLegacyPayment = await PartyLedger.findOne({
          party: supplier._id,
          transactionType: "payment",
          balanceType: "payable",
          direction: "decrease",
          referenceType: { $ne: "payment_voucher" },
          createdAt: { $gte: purchase.receivedAt },
        }).session(session);

        // Check whether an active Payment Voucher has allocated money
        // specifically to this purchase.
        const activeVoucherAllocation = await Voucher.findOne({
          party: supplier._id,
          voucherType: "payment",
          status: "posted",
          createdAt: { $gte: purchase.receivedAt },
          allocations: {
            $elemMatch: {
              documentType: "purchase",
              documentId: purchase._id,
            },
          },
        }).session(session);

        if (
          subsequentAdjustment ||
          subsequentLegacyPayment ||
          activeVoucherAllocation
        ) {
          throw new ApiError(
            409,
            "Purchase cannot be cancelled because it has an active payment allocation or subsequent payable adjustment. Review the supplier ledger first.",
          );
        }

        // Prevent the supplier payable balance from becoming negative.
        if (supplier.payableBalance < purchaseAmount) {
          throw new ApiError(
            409,
            "Purchase cannot be cancelled because the supplier payable balance is insufficient. Review supplier payments or adjustments first.",
          );
        }

        // Reverse stock using the original purchase movement costs.
        const groupedItems = new Map();

        for (const item of purchase.items) {
          const productId = item.product.toString();

          const existing = groupedItems.get(productId);

          if (existing) {
            existing.quantity = addQty(existing.quantity, item.quantity);
          } else {
            groupedItems.set(productId, {
              productId: item.product,
              quantity: item.quantity,
            });
          }
        }

        for (const [productId, item] of groupedItems) {
          // Prevent duplicate cancellation movements for this purchase/product.
          const existingCancellation = await StockMovement.findOne({
            product: item.productId,
            type: "purchase_cancel",
            referenceType: "purchase_cancel",
            referenceId: purchase._id,
          }).session(session);

          if (existingCancellation) {
            throw new ApiError(
              409,
              "A stock cancellation movement already exists for this purchase.",
            );
          }

          // Retrieve every original purchase movement for this product.
          const originalMovements = await StockMovement.find({
            product: item.productId,
            type: "purchase",
            direction: "in",
            referenceType: "purchase",
            referenceId: purchase._id,
          })
            .sort({ createdAt: 1, _id: 1 })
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

          const originalValue = originalMovements.reduce(
            (total, movement) => total + movement.quantity * movement.unitCost,
            0,
          );

          if (cmpQty(originalQuantity, item.quantity) !== 0) {
            throw new ApiError(
              409,
              `Original stock movement quantity does not match purchase quantity for product ${productId}.`,
            );
          }

          const latestOriginalMovement =
            originalMovements[originalMovements.length - 1];

          // Check subsequent stock movements for unsafe outgoing activity.
          const subsequentOutgoingMovement = await StockMovement.findOne({
            product: item.productId,
            direction: "out",
            type: { $ne: "purchase_cancel" },
            $or: [
              {
                createdAt: { $gt: latestOriginalMovement.createdAt },
              },
              {
                createdAt: latestOriginalMovement.createdAt,
                _id: { $gt: latestOriginalMovement._id },
              },
            ],
          })
            .session(session)
            .lean();

          if (subsequentOutgoingMovement) {
            throw new ApiError(
              409,
              `Purchase cannot be cancelled because later stock has been issued or adjusted for product ${productId}.`,
            );
          }

          // Reverse the original quantity and weighted original cost.
          await createStockMovement({
            productId: item.productId,
            type: "purchase_cancel",
            quantity: originalQuantity,
            unitCost: originalValue / originalQuantity,
            note: `Purchase cancelled: ${purchase.purchaseNumber}`,
            performedBy,
            referenceId: purchase._id,
            session,
          });
        }

        // Reduce the supplier's payable balance.
        if (purchaseAmount > 0) {
          supplier.payableBalance = roundMoney(
            supplier.payableBalance - purchaseAmount,
          );

          await supplier.save({ session });

          // Record the reversing ledger entry.
          await PartyLedger.create(
            [
              {
                party: supplier._id,
                transactionType: "purchase_cancel",
                balanceType: "payable",
                direction: "decrease",
                amount: purchaseAmount,
                referenceType: "purchase_cancel",
                referenceId: purchase._id,
                note: `Purchase ${purchase.purchaseNumber} cancelled.`,
                transactionDate: cancelledAt,
                performedBy,
              },
            ],
            { session },
          );
        }
      }

      // 5. Update purchase status with a conditional update.
      const cancelledPurchase = await Purchase.findOneAndUpdate(
        {
          _id: purchase._id,
          status: purchase.status,
        },
        {
          $set: {
            status: "cancelled",
            cancelledAt,
            cancelledReason: reason,
          },
        },
        {
          returnDocument: "after",
          runValidators: true,
          session,
        },
      );

      if (!cancelledPurchase) {
        throw new ApiError(
          409,
          "Purchase could not be cancelled. Its status may have changed.",
        );
      }

      result = cancelledPurchase;
    });

    return result;
  } finally {
    await session.endSession();
  }
};

// Get purchases with filters and pagination.
const getPurchases = async ({
  page = 1,
  limit = 20,
  supplier,
  status,
  search,
  startDate,
  endDate,
}) => {
  // Build the MongoDB filter.
  const filter = {};

  if (supplier) {
    filter.supplier = supplier;
  }

  if (status) {
    filter.status = status;
  }

  // Search by purchase number or supplier invoice number.
  if (search) {
    const searchRegex = new RegExp(
      search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "i",
    );

    filter.$or = [
      { purchaseNumber: searchRegex },
      { supplierInvoiceNumber: searchRegex },
      { supplierName: searchRegex },
    ];
  }

  // Filter by purchase date.
  if (startDate || endDate) {
    filter.purchaseDate = {};

    if (startDate) {
      filter.purchaseDate.$gte = new Date(`${startDate}T00:00:00.000Z`);
    }

    if (endDate) {
      filter.purchaseDate.$lte = new Date(`${endDate}T23:59:59.999Z`);
    }
  }

  // Calculate how many documents to skip.
  const skip = (page - 1) * limit;

  // Fetch purchases and total count.
  const [purchases, total] = await Promise.all([
    Purchase.find(filter)
      .populate("supplier", "name phone email gstin")
      .sort({ purchaseDate: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),

    Purchase.countDocuments(filter),
  ]);

  return {
    purchases,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1,
    },
  };
};

// Get a single purchase by ID.
const getPurchaseById = async (purchaseId) => {
  const purchase = await Purchase.findById(purchaseId)
    .populate("supplier", "name phone email gstin address city state pincode")
    .populate("createdBy", "name email")
    .populate("items.product", "name sku")
    .populate("items.unit", "name symbol")
    .lean();

  if (!purchase) {
    throw new ApiError(404, "Purchase not found.");
  }

  return purchase;
};

module.exports = {
  createPurchase,
  receivePurchase,
  cancelPurchase,
  getPurchases,
  getPurchaseById,
};
