const mongoose = require("mongoose");
const { isValidNewQuantity } = require("../../../utils/quantity");

// Individual product inside a purchase.
const purchaseItemSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: [true, "Product is required"],
    },

    // Historical product snapshots.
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
      required: [true, "Quantity is required"],
      min: [0.000001, "Quantity must be greater than zero"],
      validate: {
        validator: (value) => isValidNewQuantity(value),
        message: "Quantity cannot have more than 2 decimal places.",
      },
    },

    unitPrice: {
      type: Number,
      required: [true, "Purchase price is required"],
      min: [0, "Purchase price cannot be negative"],
    },

    discountAmount: {
      type: Number,
      default: 0,
      min: [0, "Discount cannot be negative"],
    },

    // Total GST rate and individual component rates.
    gstRate: {
      type: Number,
      default: 0,
      min: [0, "GST rate cannot be negative"],
      max: [100, "GST rate cannot exceed 100"],
    },

    cgstRate: {
      type: Number,
      default: 0,
      min: [0, "CGST rate cannot be negative"],
      max: [100, "CGST rate cannot exceed 100"],
    },

    sgstRate: {
      type: Number,
      default: 0,
      min: [0, "SGST rate cannot be negative"],
      max: [100, "SGST rate cannot exceed 100"],
    },

    igstRate: {
      type: Number,
      default: 0,
      min: [0, "IGST rate cannot be negative"],
      max: [100, "IGST rate cannot exceed 100"],
    },

    taxableAmount: {
      type: Number,
      required: true,
      min: [0, "Taxable amount cannot be negative"],
    },

    // Share of purchase-level additional costs allocated to this item.
    additionalCostAllocated: {
      type: Number,
      default: 0,
      min: [0, "Allocated additional cost cannot be negative"],
    },

    // Individual GST component amounts.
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

    // Whether GST can be claimed as Input Tax Credit.
    inputTaxCreditEligible: {
      type: Boolean,
      default: true,
    },

    // Combined GST amount.
    taxAmount: {
      type: Number,
      required: true,
      min: [0, "Tax amount cannot be negative"],
    },

    totalAmount: {
      type: Number,
      required: true,
      min: [0, "Total amount cannot be negative"],
    },
  },
  {
    _id: true,
  },
);

// Main purchase document.
const purchaseSchema = new mongoose.Schema(
  {
    purchaseNumber: {
      type: String,
      required: [true, "Purchase number is required"],
      unique: true,
      trim: true,
      uppercase: true,
    },

    supplier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Party",
      required: [true, "Supplier is required"],
    },

    // Supplier details saved as snapshots.
    supplierName: {
      type: String,
      required: [true, "Supplier name is required"],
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

    supplierInvoiceDate: {
      type: Date,
      default: null,
    },

    purchaseDate: {
      type: Date,
      required: [true, "Purchase date is required"],
      default: Date.now,
    },

    // GST treatment recorded from the supplier invoice.
    taxType: {
      type: String,
      enum: ["intra_state", "inter_state", "not_applicable"],
      default: "not_applicable",
    },

    items: {
      type: [purchaseItemSchema],
      required: true,
      validate: {
        validator: function (items) {
          return Array.isArray(items) && items.length > 0;
        },
        message: "A purchase must contain at least one product",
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

    // Additional costs directly attributable to bringing
    // purchased goods to their present location and condition.
    additionalCosts: {
      type: [
        {
          name: {
            type: String,
            required: [true, "Additional cost name is required"],
            trim: true,
            maxlength: [
              100,
              "Additional cost name cannot exceed 100 characters",
            ],
          },

          amount: {
            type: Number,
            required: [true, "Additional cost amount is required"],
            min: [0, "Additional cost cannot be negative"],
          },
        },
      ],
      default: [],
    },

    additionalCostTotal: {
      type: Number,
      default: 0,
      min: [0, "Additional cost total cannot be negative"],
    },

    taxableAmount: {
      type: Number,
      required: true,
      min: [0, "Taxable amount cannot be negative"],
    },

    // Invoice-level GST totals.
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

    notes: {
      type: String,
      trim: true,
      default: "",
      maxlength: [1000, "Notes cannot exceed 1000 characters"],
    },

    status: {
      type: String,
      enum: {
        values: ["draft", "received", "cancelled"],
        message: "Invalid purchase status",
      },
      default: "draft",
    },

    receivedAt: {
      type: Date,
      default: null,
    },

    cancelledAt: {
      type: Date,
      default: null,
    },

    cancelledReason: {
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
  },
  {
    timestamps: true,
  },
);

// Indexes for common purchase queries.
purchaseSchema.index({ purchaseDate: -1 });
purchaseSchema.index({ supplier: 1, purchaseDate: -1 });
purchaseSchema.index({ status: 1, purchaseDate: -1 });
purchaseSchema.index({ supplierInvoiceNumber: 1 });

const Purchase = mongoose.model("Purchase", purchaseSchema);

module.exports = Purchase;
