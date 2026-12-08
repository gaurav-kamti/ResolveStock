const mongoose = require("mongoose");

const Party = require("../parties/models/party.model");
const PartyLedger = require("../parties/models/partyLedger.model");

const Sale = require("../sales/models/sale.model");
const StockMovement = require("../inventory/models/stockMovement.model");
const Unit = require("../units/models/unit.model");

const SalesReturn = require("./models/salesReturn.model");
const SalesReturnCounter = require("./models/salesReturnCounter.model");

const Voucher = require("../vouchers/models/voucher.model");

const { getSalesAllocatedAmounts } = require("../vouchers/voucher.service");

const { createStockMovement } = require("../inventory/inventory.service");

const {
  addQty,
  subQty,
  cmpQty,
  toMicroUnits,
  fromMicroUnits,
  isValidNewQuantity,
  isValidInternalQuantity,
  isValidQuantityForUnit,
  getUnitMaxDecimals,
} = require("../../utils/quantity");

const ApiError = require("../../utils/ApiError");

// Round currency values to two decimal places.
const roundMoney = (amount) => {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
};

// Generate the next sales return number.
const generateSalesReturnNumber = async (session) => {
  const counter = await SalesReturnCounter.findOneAndUpdate(
    { _id: "sales_return" },
    { $inc: { sequence: 1 } },
    {
      returnDocument: "after",
      upsert: true,
      setDefaultsOnInsert: true,
      session,
    },
  );

  return `SR-${String(counter.sequence).padStart(6, "0")}`;
};

// Get posted sales returns for an invoice.
const getPostedReturns = async (saleId, session) => {
  return SalesReturn.find({
    sale: saleId,
    status: "posted",
  })
    .session(session)
    .lean();
};

// Calculate already-returned quantities and monetary amounts
// for each original invoice item.
const getReturnedItemTotals = (returns) => {
  const totals = new Map();

  const fields = [
    "quantity",
    "subtotal",
    "discountAmount",
    "taxableAmount",
    "cgstAmount",
    "sgstAmount",
    "igstAmount",
    "taxAmount",
    "totalAmount",
  ];

  for (const salesReturn of returns) {
    for (const item of salesReturn.items) {
      const key = item.saleItemId.toString();

      if (!totals.has(key)) {
        totals.set(key, Object.fromEntries(fields.map((field) => [field, 0])));
      }

      const existing = totals.get(key);

      for (const field of fields) {
        // Quantities use exact micro-unit arithmetic, not currency rounding.
        if (field === "quantity") {
          existing.quantity = addQty(
            existing.quantity,
            Number(item.quantity) || 0,
          );

          continue;
        }

        let amount;

        if (field === "subtotal") {
          // Older return documents did not store subtotal.
          // Reconstruct it from the original unit price and returned quantity.
          amount =
            item.subtotal !== undefined && item.subtotal !== null
              ? Number(item.subtotal)
              : roundMoney(
                  (Number(item.unitPrice) || 0) * (Number(item.quantity) || 0),
                );
        } else {
          amount = Number(item[field]) || 0;
        }

        // Monetary values continue using two decimal places.
        existing[field] = roundMoney(existing[field] + amount);
      }
    }
  }

  return totals;
};

// Allocate an original monetary amount proportionally to a return.
// The final return of the remaining quantity receives the exact remainder.
const allocateReturnAmount = ({
  originalAmount,
  alreadyReturnedAmount,
  originalQuantity,
  remainingQuantity,
  returnQuantity,
}) => {
  const remainingAmount = roundMoney(originalAmount - alreadyReturnedAmount);

  if (remainingAmount <= 0) {
    return 0;
  }

  if (cmpQty(returnQuantity, remainingQuantity) >= 0) {
    return remainingAmount;
  }

  const proportionalAmount = roundMoney(
    (originalAmount * returnQuantity) / originalQuantity,
  );

  return Math.min(proportionalAmount, remainingAmount);
};

// Get the original stock cost recorded when the invoice was completed.
const getOriginalSaleCosts = async (saleId, session) => {
  const movements = await StockMovement.find({
    type: "sale",
    direction: "out",
    referenceType: "sale",
    referenceId: saleId,
  })
    .session(session)
    .lean();

  const costs = new Map();

  for (const movement of movements) {
    const key = movement.product.toString();

    if (!costs.has(key)) {
      costs.set(key, movement.unitCost);
    }
  }

  return costs;
};

// Build return item snapshots using the original sale item values.
const buildReturnItems = ({
  sale,
  requestedItems,
  returnedTotals,
  originalSaleCosts,
  unitsById = new Map(),
}) => {
  const saleItemsMap = new Map(
    sale.items.map((item) => [item._id.toString(), item]),
  );

  const returnItems = [];

  for (const requestedItem of requestedItems) {
    const saleItemId = requestedItem.saleItemId.toString();

    const originalItem = saleItemsMap.get(saleItemId);

    if (!originalItem) {
      throw new ApiError(
        400,
        "One or more return items do not belong to this sales invoice.",
      );
    }

    const alreadyReturned = returnedTotals.get(saleItemId) || {
      quantity: 0,
      subtotal: 0,
      discountAmount: 0,
      taxableAmount: 0,
      cgstAmount: 0,
      sgstAmount: 0,
      igstAmount: 0,
      taxAmount: 0,
      totalAmount: 0,
    };

    const originalQuantity = fromMicroUnits(
      toMicroUnits(originalItem.quantity),
    );

    const remainingQuantity = subQty(
      originalQuantity,
      alreadyReturned.quantity,
    );

    if (!isValidInternalQuantity(requestedItem.quantity)) {
      throw new ApiError(
        400,
        `Invalid return quantity for ${originalItem.productName}.`,
      );
    }

    const returnQuantity = fromMicroUnits(toMicroUnits(requestedItem.quantity));

    const unitDoc = unitsById.get(originalItem.unit?.toString()) || {
      symbol: originalItem.unitSymbol,
    };

    const isExactLegacyRemainder =
      cmpQty(returnQuantity, remainingQuantity) === 0 &&
      !isValidQuantityForUnit(remainingQuantity, unitDoc);

    if (
      !isValidQuantityForUnit(returnQuantity, unitDoc) &&
      !isExactLegacyRemainder
    ) {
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
        `Cannot return ${returnQuantity} units of ${originalItem.productName}. Only ${remainingQuantity} units remain eligible for return.`,
      );
    }

    const productId = originalItem.product.toString();

    const stockUnitCost = originalSaleCosts.get(productId);

    if (stockUnitCost === undefined) {
      throw new ApiError(
        409,
        `Original stock cost was not found for ${originalItem.productName}.`,
      );
    }

    const allocate = (field) =>
      allocateReturnAmount({
        originalAmount: Number(originalItem[field]) || 0,
        alreadyReturnedAmount: alreadyReturned[field] || 0,
        originalQuantity,
        remainingQuantity,
        returnQuantity,
      });

    // Allocate the original invoice subtotal first.
    const originalSubtotal = roundMoney(
      (Number(originalItem.unitPrice) || 0) * originalQuantity,
    );

    const subtotal = allocateReturnAmount({
      originalAmount: originalSubtotal,
      alreadyReturnedAmount: alreadyReturned.subtotal || 0,
      originalQuantity,
      remainingQuantity,
      returnQuantity,
    });

    // Allocate discount independently.
    const discountAmount = allocate("discountAmount");

    // Derive taxable amount to guarantee subtotal reconciliation.
    const taxableAmount = roundMoney(subtotal - discountAmount);

    if (taxableAmount < 0) {
      throw new ApiError(
        409,
        `Returned discount exceeds the remaining subtotal for ${originalItem.productName}.`,
      );
    }

    // Allocate the original GST amounts.
    const cgstAmount = allocate("cgstAmount");
    const sgstAmount = allocate("sgstAmount");
    const igstAmount = allocate("igstAmount");

    const taxAmount = roundMoney(cgstAmount + sgstAmount + igstAmount);

    const totalAmount = roundMoney(taxableAmount + taxAmount);

    returnItems.push({
      saleItemId: originalItem._id,

      product: originalItem.product,
      productName: originalItem.productName,
      sku: originalItem.sku,
      hsnCode: originalItem.hsnCode,

      unit: originalItem.unit,
      unitName: originalItem.unitName,
      unitSymbol: originalItem.unitSymbol,

      quantity: returnQuantity,
      unitPrice: originalItem.unitPrice,

      subtotal,
      discountAmount,

      gstRate: originalItem.gstRate,
      cgstRate: originalItem.cgstRate,
      sgstRate: originalItem.sgstRate,
      igstRate: originalItem.igstRate,

      taxableAmount,

      cgstAmount,
      sgstAmount,
      igstAmount,

      taxAmount,
      totalAmount,

      stockUnitCost,
    });
  }

  return returnItems;
};

// Calculate the amount already received and returned against an invoice.
const getInvoiceFinancialPosition = async ({ sale, customerId, session }) => {
  const allocatedAmounts = await getSalesAllocatedAmounts(customerId, session);

  const postedReturns = await getPostedReturns(sale._id, session);

  const alreadyReceived = allocatedAmounts.get(sale._id.toString()) || 0;

  const alreadyReturned = roundMoney(
    postedReturns.reduce((total, item) => total + item.receivableReduction, 0),
  );

  const outstandingAmount = roundMoney(
    sale.grandTotal - alreadyReceived - alreadyReturned,
  );

  if (outstandingAmount < 0) {
    throw new ApiError(
      409,
      `Sales invoice ${sale.invoiceNumber} has receipts and returns exceeding its total amount.`,
    );
  }

  return {
    alreadyReceived,
    alreadyReturned,
    outstandingAmount,
  };
};

// Create and post a Sales Return.
const createSalesReturn = async ({
  saleId,
  returnDate,
  items,
  reason = "",
  notes = "",
  createdBy,
}) => {
  const session = await mongoose.startSession();

  let createdReturn;

  try {
    await session.withTransaction(async () => {
      // Find the original invoice.
      const sale = await Sale.findById(saleId).session(session);

      if (!sale) {
        throw new ApiError(404, "Sales invoice not found.");
      }

      if (sale.status !== "completed") {
        throw new ApiError(
          409,
          "Only completed sales invoices can have returns.",
        );
      }

      if (!Array.isArray(items) || items.length === 0) {
        throw new ApiError(400, "At least one return item is required.");
      }

      // Prevent duplicate sale item IDs in one return request.
      const requestedIds = items.map((item) => item.saleItemId.toString());

      if (new Set(requestedIds).size !== requestedIds.length) {
        throw new ApiError(
          400,
          "Duplicate invoice items are not allowed in one return.",
        );
      }

      // Find the customer.
      const customer = await Party.findById(sale.customer).session(session);

      if (!customer) {
        throw new ApiError(
          404,
          "Customer associated with the invoice was not found.",
        );
      }

      // Retrieve all previous posted returns.
      const previousReturns = await getPostedReturns(sale._id, session);

      const returnedTotals = getReturnedItemTotals(previousReturns);

      // Retrieve the original sale stock costs and unit rules.
      const originalSaleCosts = await getOriginalSaleCosts(sale._id, session);
      const unitIds = [
        ...new Set(sale.items.map((item) => item.unit).filter(Boolean)),
      ];
      const unitDocs = await Unit.find({ _id: { $in: unitIds } })
        .select("name symbol normalizedSymbol maxDecimals")
        .session(session)
        .lean();
      const unitsById = new Map(unitDocs.map((u) => [u._id.toString(), u]));

      // Build return item snapshots.
      const returnItems = buildReturnItems({
        sale,
        requestedItems: items,
        returnedTotals,
        originalSaleCosts,
        unitsById,
      });

      // Calculate return totals using allocated item snapshots.
      const subtotal = roundMoney(
        returnItems.reduce((total, item) => total + item.subtotal, 0),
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

      const taxTotal = roundMoney(totalCGST + totalSGST + totalIGST);

      const grandTotal = roundMoney(taxableAmount + taxTotal);

      // Zero-value returns are valid because stock is still being returned.
      if (grandTotal < 0) {
        throw new ApiError(400, "Sales return amount cannot be negative.");
      }

      // Calculate how much of this return reduces receivables
      // and how much becomes customer credit.
      const financialPosition = await getInvoiceFinancialPosition({
        sale,
        customerId: customer._id,
        session,
      });

      const receivableReduction = roundMoney(
        Math.min(grandTotal, financialPosition.outstandingAmount),
      );

      const customerCredit = roundMoney(grandTotal - receivableReduction);

      // Generate return number.
      const returnNumber = await generateSalesReturnNumber(session);

      const transactionDate = returnDate ? new Date(returnDate) : new Date();

      // Save the return document before recording stock movements.
      const [salesReturn] = await SalesReturn.create(
        [
          {
            returnNumber,

            sale: sale._id,
            invoiceNumber: sale.invoiceNumber,

            customer: customer._id,
            customerName: sale.customerName,
            customerPhone: sale.customerPhone,
            customerGSTIN: sale.customerGSTIN,
            customerAddress: sale.customerAddress,

            returnDate: transactionDate,

            items: returnItems,

            subtotal,
            discountTotal,
            taxableAmount,

            totalCGST,
            totalSGST,
            totalIGST,

            taxTotal,
            grandTotal,

            receivableReduction,
            customerCredit,

            reason,
            notes,

            status: "posted",
            createdBy,
          },
        ],
        { session },
      );

      // Restore stock at the original sale cost.
      for (const item of returnItems) {
        await createStockMovement({
          productId: item.product,
          type: "sales_return",
          quantity: item.quantity,
          unitCost: item.stockUnitCost,
          note: `Sales Return ${returnNumber} against ${sale.invoiceNumber}.`,
          performedBy: createdBy,
          referenceId: salesReturn._id,
          session,
        });
      }

      // Update customer balances.
      if (receivableReduction > 0 || customerCredit > 0) {
        const balanceUpdate = {};

        if (receivableReduction > 0) {
          balanceUpdate.receivableBalance = -receivableReduction;
        }

        if (customerCredit > 0) {
          balanceUpdate.payableBalance = customerCredit;
        }

        const customerFilter = {
          _id: customer._id,
        };

        if (receivableReduction > 0) {
          customerFilter.receivableBalance = {
            $gte: receivableReduction,
          };
        }

        const updatedCustomer = await Party.findOneAndUpdate(
          customerFilter,
          { $inc: balanceUpdate },
          {
            session,
            returnDocument: "after",
          },
        );

        if (!updatedCustomer) {
          throw new ApiError(
            409,
            "Customer receivable balance is insufficient or has changed. Refresh and try again.",
          );
        }
      }

      // Record the receivable reduction in the Party Ledger.
      if (receivableReduction > 0) {
        await PartyLedger.create(
          [
            {
              party: customer._id,
              transactionType: "sales_return",
              balanceType: "receivable",
              direction: "decrease",
              amount: receivableReduction,
              referenceType: "sales_return",
              referenceId: salesReturn._id,
              note: `Sales Return ${returnNumber} reduced the outstanding balance of ${sale.invoiceNumber}.`,
              transactionDate,
              performedBy: createdBy,
            },
          ],
          { session },
        );
      }

      // Record any excess as customer credit.
      if (customerCredit > 0) {
        await PartyLedger.create(
          [
            {
              party: customer._id,
              transactionType: "sales_return",
              balanceType: "payable",
              direction: "increase",
              amount: customerCredit,
              referenceType: "sales_return",
              referenceId: salesReturn._id,
              note: `Customer credit created through Sales Return ${returnNumber}.`,
              transactionDate,
              performedBy: createdBy,
            },
          ],
          { session },
        );
      }

      createdReturn = salesReturn;
    });

    return createdReturn;
  } finally {
    await session.endSession();
  }
};

// Get Sales Returns with pagination, filters and search.
const getSalesReturns = async ({
  page = 1,
  limit = 20,
  sale,
  customer,
  status,
  search,
  startDate,
  endDate,
} = {}) => {
  const currentPage = Number(page);
  const pageLimit = Number(limit);

  const filter = {};

  if (sale) {
    filter.sale = sale;
  }

  if (customer) {
    filter.customer = customer;
  }

  if (status) {
    filter.status = status;
  }

  if (startDate || endDate) {
    filter.returnDate = {};

    if (startDate) {
      filter.returnDate.$gte = new Date(startDate);
    }

    if (endDate) {
      const end = new Date(endDate);

      if (typeof endDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
        end.setUTCHours(23, 59, 59, 999);
      }

      filter.returnDate.$lte = end;
    }
  }

  if (search) {
    const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const searchRegex = new RegExp(escapedSearch, "i");

    filter.$or = [
      { returnNumber: searchRegex },
      { invoiceNumber: searchRegex },
      { customerName: searchRegex },
      { reason: searchRegex },
    ];
  }

  const skip = (currentPage - 1) * pageLimit;

  const [salesReturns, total] = await Promise.all([
    SalesReturn.find(filter)
      .sort({
        returnDate: -1,
        createdAt: -1,
        _id: -1,
      })
      .skip(skip)
      .limit(pageLimit)
      .lean(),

    SalesReturn.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / pageLimit);

  return {
    salesReturns,
    pagination: {
      total,
      page: currentPage,
      limit: pageLimit,
      totalPages,
      hasNextPage: currentPage < totalPages,
      hasPrevPage: currentPage > 1,
    },
  };
};

// Get a single Sales Return by ID.
const getSalesReturnById = async (salesReturnId) => {
  const salesReturn = await SalesReturn.findById(salesReturnId).lean();

  if (!salesReturn) {
    throw new ApiError(404, "Sales Return not found.");
  }

  return salesReturn;
};

// Cancel a posted Sales Return.
const cancelSalesReturn = async ({ salesReturnId, reason, cancelledBy }) => {
  const session = await mongoose.startSession();

  let cancelledReturn;

  try {
    await session.withTransaction(async () => {
      const salesReturn =
        await SalesReturn.findById(salesReturnId).session(session);

      if (!salesReturn) {
        throw new ApiError(404, "Sales Return not found.");
      }

      if (salesReturn.status === "cancelled") {
        throw new ApiError(409, "Sales Return is already cancelled.");
      }

      if (salesReturn.status !== "posted") {
        throw new ApiError(409, "Only posted Sales Returns can be cancelled.");
      }

      const customer = await Party.findById(salesReturn.customer).session(
        session,
      );

      if (!customer) {
        throw new ApiError(
          404,
          "Customer associated with this return was not found.",
        );
      }

      const customerCredit = roundMoney(salesReturn.customerCredit);

      const receivableReduction = roundMoney(salesReturn.receivableReduction);

      // Prevent reversal from consuming later customer advances.
      if (customerCredit > 0) {
        const laterAdvanceReceipt = await Voucher.findOne({
          voucherType: "receipt",
          party: salesReturn.customer,
          status: "posted",
          unallocatedAmount: { $gt: 0 },
          createdAt: { $gt: salesReturn.createdAt },
        })
          .session(session)
          .lean();

        const laterReturnCredit = await SalesReturn.findOne({
          _id: { $ne: salesReturn._id },
          customer: salesReturn.customer,
          status: "posted",
          customerCredit: { $gt: 0 },
          createdAt: { $gt: salesReturn.createdAt },
        })
          .session(session)
          .lean();

        if (laterAdvanceReceipt || laterReturnCredit) {
          throw new ApiError(
            409,
            "This return cannot be cancelled while later customer credits exist. Reverse the later credit transactions first.",
          );
        }
      }

      // Group returned quantities by product.
      const returnedProducts = new Map();

      for (const item of salesReturn.items) {
        const productId = item.product.toString();

        const currentQuantity = returnedProducts.get(productId) || 0;

        returnedProducts.set(productId, addQty(currentQuantity, item.quantity));
      }

      // Verify the original return movements and prevent unsafe cancellation.
      for (const [productId, returnedQuantity] of returnedProducts) {
        const originalMovements = await StockMovement.find({
          product: productId,
          type: "sales_return",
          direction: "in",
          referenceType: "sales_return",
          referenceId: salesReturn._id,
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

        if (cmpQty(originalQuantity, returnedQuantity) !== 0) {
          throw new ApiError(
            409,
            `Original stock movement quantity does not match Sales Return for product ${productId}.`,
          );
        }

        const latestOriginalMovement =
          originalMovements[originalMovements.length - 1];

        const subsequentOutgoingMovement = await StockMovement.findOne({
          product: productId,
          direction: "out",
          type: { $ne: "sales_return_cancel" },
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
            `Sales Return cannot be cancelled because later stock has been issued or adjusted for product ${productId}.`,
          );
        }
      }

      // Remove the returned stock again using its original cost.
      for (const item of salesReturn.items) {
        await createStockMovement({
          productId: item.product,
          type: "sales_return_cancel",
          quantity: item.quantity,
          unitCost: item.stockUnitCost,
          note: `Cancellation of Sales Return ${salesReturn.returnNumber}.`,
          performedBy: cancelledBy,
          referenceId: salesReturn._id,
          session,
        });
      }

      // Restore the original receivable reduction and remove
      // customer credit created by this return.
      const balanceUpdate = {};

      if (receivableReduction > 0) {
        balanceUpdate.receivableBalance = receivableReduction;
      }

      if (customerCredit > 0) {
        balanceUpdate.payableBalance = -customerCredit;
      }

      if (Object.keys(balanceUpdate).length > 0) {
        const customerFilter = {
          _id: customer._id,
        };

        if (customerCredit > 0) {
          customerFilter.payableBalance = {
            $gte: customerCredit,
          };
        }

        const updatedCustomer = await Party.findOneAndUpdate(
          customerFilter,
          { $inc: balanceUpdate },
          {
            session,
            returnDocument: "after",
          },
        );

        if (!updatedCustomer) {
          throw new ApiError(
            409,
            "Customer credit balance is insufficient or has changed. Cancellation could not be completed.",
          );
        }
      }

      const cancellationDate = new Date();

      // Reverse the receivable reduction.
      if (receivableReduction > 0) {
        await PartyLedger.create(
          [
            {
              party: customer._id,
              transactionType: "sales_return",
              balanceType: "receivable",
              direction: "increase",
              amount: receivableReduction,
              referenceType: "sales_return",
              referenceId: salesReturn._id,
              note: `Reversal of Sales Return ${salesReturn.returnNumber}. Reason: ${reason}`,
              transactionDate: cancellationDate,
              performedBy: cancelledBy,
            },
          ],
          { session },
        );
      }

      // Reverse customer credit.
      if (customerCredit > 0) {
        await PartyLedger.create(
          [
            {
              party: customer._id,
              transactionType: "sales_return",
              balanceType: "payable",
              direction: "decrease",
              amount: customerCredit,
              referenceType: "sales_return",
              referenceId: salesReturn._id,
              note: `Reversal of customer credit from Sales Return ${salesReturn.returnNumber}. Reason: ${reason}`,
              transactionDate: cancellationDate,
              performedBy: cancelledBy,
            },
          ],
          { session },
        );
      }

      // Mark the return as cancelled.
      salesReturn.status = "cancelled";
      salesReturn.cancelledAt = cancellationDate;
      salesReturn.cancellationReason = reason;
      salesReturn.cancelledBy = cancelledBy;

      await salesReturn.save({ session });

      cancelledReturn = salesReturn;
    });

    return cancelledReturn;
  } finally {
    await session.endSession();
  }
};

module.exports = {
  generateSalesReturnNumber,
  createSalesReturn,
  getSalesReturns,
  getSalesReturnById,
  cancelSalesReturn,
};
