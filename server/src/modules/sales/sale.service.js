const mongoose = require("mongoose");

const Party = require("../parties/models/party.model");
const Product = require("../products/models/product.model");
const Sale = require("./models/sale.model");
const SaleCounter = require("./models/saleCounter.model");
const SalesReturn = require("../salesReturns/models/salesReturn.model");
const PartyLedger = require("../parties/models/partyLedger.model");
const { createStockMovement } = require("../inventory/inventory.service");
const StockMovement = require("../inventory/models/stockMovement.model");
const Voucher = require("../vouchers/models/voucher.model");
const BusinessSettings = require("../settings/models/businessSettings.model");

const { getIndiaStateByCode } = require("../../utils/indiaStates");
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

// Generate the next sales invoice number.
const generateInvoiceNumber = async (session) => {
  const counter = await SaleCounter.findOneAndUpdate(
    { _id: "sales_invoice" },
    { $inc: { sequence: 1 } },
    {
      returnDocument: "after",
      upsert: true,
      setDefaultsOnInsert: true,
      session,
    },
  );

  return `INV-${String(counter.sequence).padStart(6, "0")}`;
};

// Create a draft sales invoice.

// Create a draft sales invoice.
const createSale = async ({
  customerId,
  invoiceDate,
  items,
  notes = "",
  placeOfSupplyStateCode,
  createdBy,
}) => {
  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      // 1. Load business settings.
      const business = await BusinessSettings.findOne({
        profileKey: "default",
      }).session(session);

      if (!business) {
        throw new ApiError(
          400,
          "Business settings must be configured before creating sales invoices.",
        );
      }

      const registrationType = business.gstRegistrationType || "unregistered";

      // 2. Verify customer eligibility.
      const customer = await Party.findOne({
        _id: customerId,
        isActive: true,
        type: { $in: ["customer", "both"] },
      }).session(session);

      if (!customer) {
        throw new ApiError(
          404,
          "Customer not found, inactive, or not registered as a customer.",
        );
      }

      // 3. Determine place of supply.
      const supplyStateCode =
        placeOfSupplyStateCode || customer.stateCode || "";

      let supplyState = "";

      if (supplyStateCode) {
        const state = getIndiaStateByCode(supplyStateCode);

        if (!state) {
          throw new ApiError(400, "Invalid place of supply state code.");
        }

        supplyState = state.name;
      }

      // 4. Determine GST treatment.
      let taxType = "not_applicable";
      let documentType = "sales_invoice";

      if (registrationType === "regular") {
        if (!business.gstin || !business.stateCode) {
          throw new ApiError(
            400,
            "A valid business GSTIN and registered state code are required for regular GST invoices.",
          );
        }

        if (!supplyStateCode) {
          throw new ApiError(
            400,
            "Place of supply is required for GST invoices. Add the customer's state code or provide a place-of-supply state code.",
          );
        }

        taxType =
          business.stateCode === supplyStateCode
            ? "intra_state"
            : "inter_state";

        documentType = "tax_invoice";
      } else if (registrationType === "composition") {
        documentType = "bill_of_supply";
      }

      // 5. Prepare invoice items and calculate totals.
      const saleItems = [];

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

        const unitPrice = item.unitPrice ?? product.sellingPrice;

        const itemSubtotal = roundMoney(item.quantity * unitPrice);

        const itemDiscount = roundMoney(item.discountAmount ?? 0);

        if (itemDiscount > itemSubtotal) {
          throw new ApiError(
            400,
            `Discount cannot exceed the item amount for "${product.name}".`,
          );
        }

        const itemTaxableAmount = roundMoney(itemSubtotal - itemDiscount);

        // Preserve the product's GST rate as a classification.
        const gstRate = item.gstRate ?? product.gstRate;

        // Actual GST is charged only for regular registration.
        let cgstRate = 0;
        let sgstRate = 0;
        let igstRate = 0;

        let cgstAmount = 0;
        let sgstAmount = 0;
        let igstAmount = 0;

        if (registrationType === "regular") {
          if (taxType === "intra_state") {
            cgstRate = gstRate / 2;
            sgstRate = gstRate / 2;

            cgstAmount = roundMoney((itemTaxableAmount * cgstRate) / 100);

            sgstAmount = roundMoney((itemTaxableAmount * sgstRate) / 100);
          } else {
            igstRate = gstRate;

            igstAmount = roundMoney((itemTaxableAmount * igstRate) / 100);
          }
        }

        const itemTaxAmount = roundMoney(cgstAmount + sgstAmount + igstAmount);

        const itemTotal = roundMoney(itemTaxableAmount + itemTaxAmount);

        // Save product, unit and tax snapshots.
        saleItems.push({
          product: product._id,
          productName: product.name,
          sku: product.sku,
          hsnCode: product.hsnCode || "",

          unit: product.unit._id,
          unitName: product.unit.name,
          unitSymbol: product.unit.symbol,

          quantity: item.quantity,
          unitPrice,
          discountAmount: itemDiscount,

          gstRate,

          cgstRate,
          sgstRate,
          igstRate,

          taxableAmount: itemTaxableAmount,

          cgstAmount,
          sgstAmount,
          igstAmount,

          taxAmount: itemTaxAmount,
          totalAmount: itemTotal,
        });

        subtotal += itemSubtotal;
        discountTotal += itemDiscount;
        taxableAmount += itemTaxableAmount;

        totalCGST += cgstAmount;
        totalSGST += sgstAmount;
        totalIGST += igstAmount;

        taxTotal += itemTaxAmount;
        grandTotal += itemTotal;
      }

      // 6. Round invoice totals.
      subtotal = roundMoney(subtotal);
      discountTotal = roundMoney(discountTotal);
      taxableAmount = roundMoney(taxableAmount);

      totalCGST = roundMoney(totalCGST);
      totalSGST = roundMoney(totalSGST);
      totalIGST = roundMoney(totalIGST);

      taxTotal = roundMoney(taxTotal);
      grandTotal = roundMoney(grandTotal);

      // 7. Generate invoice number.
      const invoiceNumber = await generateInvoiceNumber(session);

      // 8. Create draft invoice with historical snapshots.
      const [sale] = await Sale.create(
        [
          {
            invoiceNumber,

            documentType,
            taxType,

            customer: customer._id,
            customerName: customer.name,
            customerPhone: customer.phone,
            customerGSTIN: customer.gstin,
            customerAddress: customer.address,
            customerCity: customer.city,
            customerState: customer.state,
            customerStateCode: customer.stateCode,
            customerPincode: customer.pincode,

            placeOfSupplyState: supplyState,
            placeOfSupplyStateCode: supplyStateCode,

            businessName: business.businessName,
            businessLegalName: business.legalName,
            businessGSTIN: business.gstin,
            businessPAN: business.pan,

            businessAddress: business.address,
            businessCity: business.city,
            businessState: business.state,
            businessStateCode: business.stateCode,
            businessPincode: business.pincode,

            businessPhone: business.phone,
            businessEmail: business.email,
            businessWebsite: business.website,
            businessLogoUrl: business.logoUrl,

            gstRegistrationType: registrationType,

            invoiceDate: invoiceDate ? new Date(invoiceDate) : new Date(),

            items: saleItems,

            subtotal,
            discountTotal,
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

      result = sale;
    });

    return result;
  } catch (error) {
    if (error.code === 11000 && error.keyPattern?.invoiceNumber) {
      throw new ApiError(409, "Invoice number already exists. Please retry.");
    }

    throw error;
  } finally {
    await session.endSession();
  }
};

// Complete a draft sales invoice and update stock and customer ledger.
const completeSale = async ({ saleId, performedBy }) => {
  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      // 1. Find the sales invoice.
      const sale = await Sale.findById(saleId).session(session);

      if (!sale) {
        throw new ApiError(404, "Sales invoice not found.");
      }

      // 2. Only draft invoices can be completed.
      if (sale.status !== "draft") {
        throw new ApiError(
          400,
          `Only draft invoices can be completed. Current status: ${sale.status}.`,
        );
      }

      // 3. Verify that the customer exists and is eligible.
      const customer = await Party.findOne({
        _id: sale.customer,
        isActive: true,
        type: { $in: ["customer", "both"] },
      }).session(session);

      if (!customer) {
        throw new ApiError(
          404,
          "Customer not found, inactive, or not registered as a customer.",
        );
      }

      // 4. Deduct stock for every invoice item.
      for (const item of sale.items) {
        await createStockMovement({
          productId: item.product,
          type: "sale",
          quantity: item.quantity,
          note: `Sales invoice completed: ${sale.invoiceNumber}`,
          performedBy,
          referenceId: sale._id,
          session,
        });
      }

      // 5. Record the actual completion time.
      const completedAt = new Date();

      // 6. Increase the customer's receivable balance.
      const saleAmount = roundMoney(sale.grandTotal);

      if (saleAmount > 0) {
        customer.receivableBalance = roundMoney(
          customer.receivableBalance + saleAmount,
        );

        await customer.save({ session });

        // 7. Create the customer ledger entry.
        await PartyLedger.create(
          [
            {
              party: customer._id,
              transactionType: "sale",
              balanceType: "receivable",
              direction: "increase",
              amount: saleAmount,
              referenceType: "sale",
              referenceId: sale._id,
              note: `Sales invoice ${sale.invoiceNumber} completed.`,
              transactionDate: completedAt,
              performedBy,
            },
          ],
          { session },
        );
      }

      // 8. Change invoice status using a conditional update.
      const completedSale = await Sale.findOneAndUpdate(
        {
          _id: sale._id,
          status: "draft",
        },
        {
          $set: {
            status: "completed",
            completedAt,
          },
        },
        {
          returnDocument: "after",
          runValidators: true,
          session,
        },
      );

      if (!completedSale) {
        throw new ApiError(
          409,
          "Sales invoice could not be completed. Its status may have changed.",
        );
      }

      result = completedSale;
    });

    return result;
  } finally {
    await session.endSession();
  }
};

// Cancel a completed sales invoice and reverse its stock and ledger effects.
const cancelSale = async ({ saleId, reason = "", cancelledBy }) => {
  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      // 1. Find the sales invoice.
      const sale = await Sale.findById(saleId).session(session);

      if (!sale) {
        throw new ApiError(404, "Sales invoice not found.");
      }

      // 2. Only completed invoices can be cancelled.
      if (sale.status !== "completed") {
        throw new ApiError(
          400,
          `Only completed invoices can be cancelled. Current status: ${sale.status}.`,
        );
      }

      // 3. Prevent cancellation if this invoice has posted sales returns.
      const postedSalesReturn = await SalesReturn.findOne({
        sale: sale._id,
        status: "posted",
      })
        .session(session)
        .lean();

      if (postedSalesReturn) {
        throw new ApiError(
          409,
          `This invoice has a posted Sales Return (${postedSalesReturn.returnNumber}). Cancel the Sales Return before cancelling the invoice.`,
        );
      }

      // 3. Prevent cancellation if a posted receipt voucher
      // has an allocation against this sales invoice.
      const allocatedReceipt = await Voucher.findOne({
        voucherType: "receipt",
        status: "posted",
        party: sale.customer,
        allocations: {
          $elemMatch: {
            documentType: "sales",
            documentId: sale._id,
          },
        },
      }).session(session);

      if (allocatedReceipt) {
        throw new ApiError(
          409,
          `This invoice has an allocation in Receipt Voucher ${allocatedReceipt.voucherNumber}. Reverse that allocation or cancel the receipt voucher first.`,
        );
      }

      // 4. Retrieve the original stock movements.
      const originalMovements = await StockMovement.find({
        type: "sale",
        direction: "out",
        referenceType: "sale",
        referenceId: sale._id,
      })
        .sort({ createdAt: 1, _id: 1 })
        .session(session);

      if (originalMovements.length === 0) {
        throw new ApiError(
          409,
          "Original stock movements were not found. Invoice cancellation cannot safely restore inventory.",
        );
      }

      // 5. Calculate expected and actual quantities per product.
      const expectedQuantities = new Map();
      const actualQuantities = new Map();

      for (const item of sale.items) {
        const productId = item.product.toString();

        const currentQuantity = expectedQuantities.get(productId) ?? 0;

        expectedQuantities.set(
          productId,
          addQty(currentQuantity, item.quantity),
        );
      }

      for (const movement of originalMovements) {
        const productId = movement.product.toString();

        const currentQuantity = actualQuantities.get(productId) ?? 0;

        actualQuantities.set(
          productId,
          addQty(currentQuantity, movement.quantity),
        );
      }

      // Verify that every invoice item has matching stock movements.
      if (expectedQuantities.size !== actualQuantities.size) {
        throw new ApiError(
          409,
          "Original stock movements do not match the invoice items. Cancellation was stopped to protect inventory.",
        );
      }

      for (const [productId, expectedQuantity] of expectedQuantities) {
        const actualQuantity = actualQuantities.get(productId);

        if (
          actualQuantity === undefined ||
          cmpQty(actualQuantity, expectedQuantity) !== 0
        ) {
          throw new ApiError(
            409,
            "Original stock movement quantities do not match the invoice. Cancellation was stopped to protect inventory.",
          );
        }
      }

      // 6. Restore stock using the original recorded costs.
      for (const movement of originalMovements) {
        await createStockMovement({
          productId: movement.product,
          type: "sales_cancel",
          quantity: movement.quantity,
          unitCost: movement.unitCost,
          note: `Stock restored after cancellation of invoice ${sale.invoiceNumber}.`,
          performedBy: cancelledBy,
          referenceId: sale._id,
          session,
        });
      }

      // 7. Reverse the customer's receivable balance.
      const saleAmount = roundMoney(sale.grandTotal);

      if (saleAmount > 0) {
        const updatedCustomer = await Party.findOneAndUpdate(
          {
            _id: sale.customer,
            receivableBalance: { $gte: saleAmount },
          },
          {
            $inc: {
              receivableBalance: -saleAmount,
            },
          },
          {
            session,
            returnDocument: "after",
          },
        );

        if (!updatedCustomer) {
          throw new ApiError(
            409,
            "Customer receivable balance is insufficient or has changed. Invoice cancellation could not be completed.",
          );
        }

        // 8. Record the reversal in the customer ledger.
        await PartyLedger.create(
          [
            {
              party: sale.customer,
              transactionType: "sale_cancel",
              balanceType: "receivable",
              direction: "decrease",
              amount: saleAmount,
              referenceType: "sale_cancel",
              referenceId: sale._id,
              note: `Sales invoice ${sale.invoiceNumber} cancelled. Reason: ${reason || "Not provided"}`,
              transactionDate: new Date(),
              performedBy: cancelledBy,
            },
          ],
          { session },
        );
      }

      // 9. Update invoice status conditionally.
      const cancelledAt = new Date();

      const cancelledSale = await Sale.findOneAndUpdate(
        {
          _id: sale._id,
          status: "completed",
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

      if (!cancelledSale) {
        throw new ApiError(
          409,
          "Sales invoice could not be cancelled. Its status may have changed.",
        );
      }

      result = cancelledSale;
    });

    return result;
  } finally {
    await session.endSession();
  }
};

// Get sales invoices with filters and pagination.
const getSales = async ({
  page = 1,
  limit = 20,
  customer,
  status,
  search,
  startDate,
  endDate,
}) => {
  // Build the MongoDB filter.
  const filter = {};

  if (customer) {
    filter.customer = customer;
  }

  if (status) {
    filter.status = status;
  }

  // Search by invoice number or customer name.
  if (search) {
    const searchRegex = new RegExp(
      search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "i",
    );

    filter.$or = [
      { invoiceNumber: searchRegex },
      { customerName: searchRegex },
    ];
  }

  // Filter by invoice date.
  if (startDate || endDate) {
    filter.invoiceDate = {};

    if (startDate) {
      filter.invoiceDate.$gte = new Date(`${startDate}T00:00:00.000Z`);
    }

    if (endDate) {
      filter.invoiceDate.$lte = new Date(`${endDate}T23:59:59.999Z`);
    }
  }

  // Calculate how many documents to skip.
  const skip = (page - 1) * limit;

  // Fetch invoices and total count.
  const [sales, total] = await Promise.all([
    Sale.find(filter)
      .populate("customer", "name phone email gstin")
      .sort({ invoiceDate: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),

    Sale.countDocuments(filter),
  ]);

  return {
    sales,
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

// Get a single sales invoice by ID.
const getSaleById = async (saleId) => {
  const sale = await Sale.findById(saleId)
    .populate("customer", "name phone email gstin address city state pincode")
    .populate("createdBy", "name email")
    .populate("items.product", "name sku")
    .populate("items.unit", "name symbol")
    .lean();

  if (!sale) {
    throw new ApiError(404, "Sales invoice not found.");
  }

  return sale;
};

module.exports = {
  createSale,
  completeSale,
  cancelSale,
  getSales,
  getSaleById,
};
