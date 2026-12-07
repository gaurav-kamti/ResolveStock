const mongoose = require("mongoose");
const { isValidInternalQuantity } = require("../../../utils/quantity");

// Individual product returned against an original sales invoice item.
const salesReturnItemSchema = new mongoose.Schema(
  {
    saleItemId: {
      type: mongoose.Schema.Types.ObjectId,
      required: [true, "Original sale item is required"],
    },

    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: [true, "Product is required"],
    },

    // Product details copied from the original invoice.
    productName: {
      type: String,
      required: [true, "Product name is required"],
      trim: true,
    },

    sku: {
      type: String,
      required: [true, "Product SKU is required"],
      trim: true,
    },

    hsnCode: {
      type: String,
      trim: true,
      default: "",
      maxlength: [20, "HSN/SAC code cannot exceed 20 characters"],
    },

    unit: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Unit",
      required: [true, "Product unit is required"],
    },

    unitName: {
      type: String,
      required: [true, "Unit name is required"],
      trim: true,
    },

    unitSymbol: {
      type: String,
      required: [true, "Unit symbol is required"],
      trim: true,
    },

    quantity: {
      type: Number,
      required: [true, "Return quantity is required"],
      min: [0.000001, "Return quantity must be greater than zero"],
      validate: {
        validator: (value) => isValidInternalQuantity(value),
        message: "Return quantity cannot have more than 6 decimal places.",
      },
    },

    unitPrice: {
      type: Number,
      required: [true, "Original selling price is required"],
      min: [0, "Selling price cannot be negative"],
    },

    discountAmount: {
      type: Number,
      default: 0,
      min: [0, "Discount cannot be negative"],
    },

    gstRate: {
      type: Number,
      default: 0,
      min: [0, "GST rate cannot be negative"],
      max: [100, "GST rate cannot exceed 100"],
    },

    cgstRate: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },

    sgstRate: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },

    igstRate: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },

    taxableAmount: {
      type: Number,
      required: true,
      min: [0, "Taxable amount cannot be negative"],
    },

    cgstAmount: {
      type: Number,
      default: 0,
      min: [0, "CGST cannot be negative"],
    },

    sgstAmount: {
      type: Number,
      default: 0,
      min: [0, "SGST cannot be negative"],
    },

    igstAmount: {
      type: Number,
      default: 0,
      min: [0, "IGST cannot be negative"],
    },

    taxAmount: {
      type: Number,
      required: true,
      min: [0, "Tax cannot be negative"],
    },

    totalAmount: {
      type: Number,
      required: true,
      min: [0, "Total amount cannot be negative"],
    },

    subtotal: {
      type: Number,
      required: true,
      min: [0, "Subtotal cannot be negative"],
    },

    // Cost of the stock when it was originally sold.
    // Used to value the returned stock.
    stockUnitCost: {
      type: Number,
      required: [true, "Stock unit cost is required"],
      min: [0, "Stock unit cost cannot be negative"],
    },
  },
  {
    _id: true,
  },
);

// Main sales return document.
const salesReturnSchema = new mongoose.Schema(
  {
    returnNumber: {
      type: String,
      required: [true, "Return number is required"],
      unique: true,
      trim: true,
      uppercase: true,
    },

    sale: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Sale",
      required: [true, "Original sales invoice is required"],
    },

    invoiceNumber: {
      type: String,
      required: [true, "Original invoice number is required"],
      trim: true,
    },

    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Party",
      required: [true, "Customer is required"],
    },

    // Customer details copied from the original invoice.
    customerName: {
      type: String,
      required: [true, "Customer name is required"],
      trim: true,
    },

    customerPhone: {
      type: String,
      trim: true,
      default: "",
    },

    customerGSTIN: {
      type: String,
      trim: true,
      default: "",
    },

    customerAddress: {
      type: String,
      trim: true,
      default: "",
    },

    customerCity: {
      type: String,
      trim: true,
      default: "",
    },

    customerState: {
      type: String,
      trim: true,
      default: "",
    },

    customerStateCode: {
      type: String,
      trim: true,
      default: "",
    },

    customerPincode: {
      type: String,
      trim: true,
      default: "",
    },

    returnDate: {
      type: Date,
      required: [true, "Return date is required"],
      default: Date.now,
    },

    items: {
      type: [salesReturnItemSchema],
      required: true,
      validate: {
        validator: function (items) {
          return Array.isArray(items) && items.length > 0;
        },
        message: "A sales return must contain at least one product",
      },
    },

    subtotal: {
      type: Number,
      required: true,
      min: [0, "Subtotal cannot be negative"],
    },

    discountTotal: {
      type: Number,
      default: 0,
      min: [0, "Discount cannot be negative"],
    },

    taxableAmount: {
      type: Number,
      required: true,
      min: [0, "Taxable amount cannot be negative"],
    },

    totalCGST: {
      type: Number,
      default: 0,
      min: [0, "Total CGST cannot be negative"],
    },

    totalSGST: {
      type: Number,
      default: 0,
      min: [0, "Total SGST cannot be negative"],
    },

    totalIGST: {
      type: Number,
      default: 0,
      min: [0, "Total IGST cannot be negative"],
    },

    taxTotal: {
      type: Number,
      default: 0,
      min: [0, "Tax cannot be negative"],
    },

    grandTotal: {
      type: Number,
      required: true,
      min: [0, "Grand total cannot be negative"],
    },

    // Amount by which the customer's outstanding receivable is reduced.
    receivableReduction: {
      type: Number,
      required: true,
      min: [0, "Receivable reduction cannot be negative"],
    },

    // Remaining return amount recorded as customer credit/payable.
    customerCredit: {
      type: Number,
      required: true,
      min: [0, "Customer credit cannot be negative"],
    },

    reason: {
      type: String,
      trim: true,
      default: "",
      maxlength: [500, "Return reason cannot exceed 500 characters"],
    },

    notes: {
      type: String,
      trim: true,
      default: "",
      maxlength: [1000, "Notes cannot exceed 1000 characters"],
    },

    status: {
      type: String,
      enum: {
        values: ["posted", "cancelled"],
        message: "Invalid sales return status",
      },
      default: "posted",
    },

    cancelledAt: {
      type: Date,
      default: null,
    },

    cancellationReason: {
      type: String,
      trim: true,
      default: "",
      maxlength: [500, "Cancellation reason cannot exceed 500 characters"],
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Creator is required"],
    },

    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

// Indexes for common sales return queries.
salesReturnSchema.index({ sale: 1, createdAt: -1 });
salesReturnSchema.index({ customer: 1, returnDate: -1 });
salesReturnSchema.index({ status: 1, returnDate: -1 });

const SalesReturn = mongoose.model("SalesReturn", salesReturnSchema);

module.exports = SalesReturn;
