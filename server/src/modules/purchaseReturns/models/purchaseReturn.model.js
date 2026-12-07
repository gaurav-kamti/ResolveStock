const mongoose = require("mongoose");
const { isValidNewQuantity } = require("../../../utils/quantity");

// Individual product inside a purchase return.
const purchaseReturnItemSchema = new mongoose.Schema(
  {
    purchaseItemId: {
      type: mongoose.Schema.Types.ObjectId,
      required: [true, "Original purchase item is required"],
    },

    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: [true, "Product is required"],
    },

    productName: {
      type: String,
      required: true,
      trim: true,
    },

    sku: {
      type: String,
      required: true,
      trim: true,
    },

    hsnCode: {
      type: String,
      trim: true,
      default: "",
    },

    unit: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Unit",
      required: true,
    },

    unitName: {
      type: String,
      required: true,
      trim: true,
    },

    unitSymbol: {
      type: String,
      required: true,
      trim: true,
    },

    quantity: {
      type: Number,
      required: true,
      min: [0.000001, "Return quantity must be greater than zero"],
      validate: {
        validator: (value) => isValidNewQuantity(value),
        message: "Return quantity cannot have more than 2 decimal places.",
      },
    },

    unitPrice: {
      type: Number,
      required: true,
      min: [0, "Purchase price cannot be negative"],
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

    inputTaxCreditEligible: {
      type: Boolean,
      default: true,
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

    stockUnitCost: {
      type: Number,
      required: true,
      min: [0, "Stock unit cost cannot be negative"],
    },
  },
  {
    _id: true,
  },
);

// Main Purchase Return document.
const purchaseReturnSchema = new mongoose.Schema(
  {
    returnNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },

    purchase: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Purchase",
      required: true,
    },

    purchaseNumber: {
      type: String,
      required: true,
      trim: true,
    },

    supplier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Party",
      required: true,
    },

    supplierName: {
      type: String,
      required: true,
      trim: true,
    },

    supplierGSTIN: {
      type: String,
      trim: true,
      default: "",
    },

    supplierInvoiceNumber: {
      type: String,
      trim: true,
      default: "",
    },

    returnDate: {
      type: Date,
      required: true,
      default: Date.now,
    },

    taxType: {
      type: String,
      enum: ["intra_state", "inter_state", "not_applicable"],
      default: "not_applicable",
    },

    items: {
      type: [purchaseReturnItemSchema],
      required: true,
      validate: {
        validator: (items) => Array.isArray(items) && items.length > 0,
        message: "A purchase return must contain at least one product",
      },
    },

    subtotal: {
      type: Number,
      required: true,
      min: 0,
    },

    discountTotal: {
      type: Number,
      default: 0,
      min: 0,
    },

    taxableAmount: {
      type: Number,
      required: true,
      min: 0,
    },

    totalCGST: {
      type: Number,
      default: 0,
      min: 0,
    },

    totalSGST: {
      type: Number,
      default: 0,
      min: 0,
    },

    totalIGST: {
      type: Number,
      default: 0,
      min: 0,
    },

    taxTotal: {
      type: Number,
      default: 0,
      min: 0,
    },

    grandTotal: {
      type: Number,
      required: true,
      min: 0,
    },

    payableReduction: {
      type: Number,
      required: true,
      min: 0,
    },

    supplierCredit: {
      type: Number,
      required: true,
      min: 0,
    },

    reason: {
      type: String,
      trim: true,
      default: "",
      maxlength: [500, "Reason cannot exceed 500 characters"],
    },

    notes: {
      type: String,
      trim: true,
      default: "",
      maxlength: [1000, "Notes cannot exceed 1000 characters"],
    },

    status: {
      type: String,
      enum: ["posted", "cancelled"],
      default: "posted",
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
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

// Indexes.
purchaseReturnSchema.index({ returnDate: -1 });
purchaseReturnSchema.index({ purchase: 1, status: 1 });
purchaseReturnSchema.index({ supplier: 1, returnDate: -1 });
purchaseReturnSchema.index({ status: 1, returnDate: -1 });

const PurchaseReturn = mongoose.model("PurchaseReturn", purchaseReturnSchema);

module.exports = PurchaseReturn;
