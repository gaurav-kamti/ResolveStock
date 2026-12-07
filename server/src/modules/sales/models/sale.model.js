const mongoose = require("mongoose");
const { isValidNewQuantity } = require("../../../utils/quantity");

// Individual product inside a sales invoice.
const saleItemSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: [true, "Product is required"],
    },

    // Product details saved as snapshots.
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
      required: [true, "Selling price is required"],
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

    // GST component rates.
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

    // Individual GST amounts.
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

    // Combined GST amount.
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
  },
  {
    _id: true,
  },
);

// Main sales document.
const saleSchema = new mongoose.Schema(
  {
    invoiceNumber: {
      type: String,
      required: [true, "Invoice number is required"],
      unique: true,
      trim: true,
      uppercase: true,
    },

    // Document classification.
    documentType: {
      type: String,
      enum: ["tax_invoice", "bill_of_supply", "sales_invoice"],
      default: "sales_invoice",
    },

    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Party",
      required: [true, "Customer is required"],
    },

    // Customer details saved as snapshots.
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

    // Place of supply can differ from the customer's registered address.
    placeOfSupplyState: {
      type: String,
      trim: true,
      default: "",
    },

    placeOfSupplyStateCode: {
      type: String,
      trim: true,
      default: "",
    },

    // GST treatment applied to this invoice.
    taxType: {
      type: String,
      enum: ["intra_state", "inter_state", "not_applicable"],
      default: "not_applicable",
    },

    // Business details saved as snapshots.
    // Business details saved as historical snapshots.
    businessName: {
      type: String,
      trim: true,
      default: "",
    },

    businessLegalName: {
      type: String,
      trim: true,
      default: "",
    },

    businessGSTIN: {
      type: String,
      trim: true,
      default: "",
    },

    businessPAN: {
      type: String,
      trim: true,
      default: "",
    },

    businessAddress: {
      type: String,
      trim: true,
      default: "",
    },

    businessCity: {
      type: String,
      trim: true,
      default: "",
    },

    businessState: {
      type: String,
      trim: true,
      default: "",
    },

    businessStateCode: {
      type: String,
      trim: true,
      default: "",
    },

    businessPincode: {
      type: String,
      trim: true,
      default: "",
    },

    businessPhone: {
      type: String,
      trim: true,
      default: "",
    },

    businessEmail: {
      type: String,
      trim: true,
      default: "",
    },

    businessWebsite: {
      type: String,
      trim: true,
      default: "",
    },

    businessLogoUrl: {
      type: String,
      trim: true,
      default: "",
    },

    gstRegistrationType: {
      type: String,
      enum: ["regular", "composition", "unregistered"],
      default: "unregistered",
    },

    invoiceDate: {
      type: Date,
      required: [true, "Invoice date is required"],
      default: Date.now,
    },

    items: {
      type: [saleItemSchema],
      required: true,
      validate: {
        validator: function (items) {
          return Array.isArray(items) && items.length > 0;
        },
        message: "A sales invoice must contain at least one product",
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

    // Combined GST total.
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
        values: ["draft", "completed", "cancelled"],
        message: "Invalid sales status",
      },
      default: "draft",
    },

    completedAt: {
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

// Indexes for common sales queries.
saleSchema.index({ invoiceDate: -1 });
saleSchema.index({ customer: 1, invoiceDate: -1 });
saleSchema.index({ status: 1, invoiceDate: -1 });

const Sale = mongoose.model("Sale", saleSchema);

module.exports = Sale;
