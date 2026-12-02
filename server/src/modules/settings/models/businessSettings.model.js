  const mongoose = require("mongoose");
  const { isValidIndiaStateCode } = require("../../../utils/indiaStates");

  const businessSettingsSchema = new mongoose.Schema(
    {
      // A fixed key ensures only one business profile exists.
      profileKey: {
        type: String,
        default: "default",
        unique: true,
        immutable: true,
      },

      // Business identity
      businessName: {
        type: String,
        trim: true,
        default: "",
        maxlength: [150, "Business name cannot exceed 150 characters"],
      },

      legalName: {
        type: String,
        trim: true,
        default: "",
        maxlength: [150, "Legal name cannot exceed 150 characters"],
      },

      // Tax registration
      gstin: {
        type: String,
        trim: true,
        uppercase: true,
        default: "",
        match: [
          /^(?:[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])?$/,
          "Invalid GSTIN format",
        ],
      },

      gstRegistrationType: {
        type: String,
        enum: {
          values: ["regular", "composition", "unregistered"],
          message: "Invalid GST registration type",
        },
        default: "unregistered",
        required: true,
      },

      pan: {
        type: String,
        trim: true,
        uppercase: true,
        default: "",
        match: [/^(?:[A-Z]{5}[0-9]{4}[A-Z])?$/, "Invalid PAN format"],
      },

      // Registered business location
      state: {
        type: String,
        trim: true,
        default: "",
        maxlength: [100, "State cannot exceed 100 characters"],
      },

      stateCode: {
        type: String,
        trim: true,
        default: "",
        match: [/^(?:\d{2})?$/, "State code must contain exactly 2 digits"],
      },

      address: {
        type: String,
        trim: true,
        default: "",
        maxlength: [300, "Address cannot exceed 300 characters"],
      },

      city: {
        type: String,
        trim: true,
        default: "",
        maxlength: [100, "City cannot exceed 100 characters"],
      },

      pincode: {
        type: String,
        trim: true,
        default: "",
        match: [/^(?:\d{6})?$/, "Pincode must contain exactly 6 digits"],
      },

      // Contact information
      phone: {
        type: String,
        trim: true,
        default: "",
        maxlength: [20, "Phone number cannot exceed 20 characters"],
      },

      email: {
        type: String,
        trim: true,
        lowercase: true,
        default: "",
        maxlength: [100, "Email cannot exceed 100 characters"],
      },

      website: {
        type: String,
        trim: true,
        default: "",
        maxlength: [200, "Website cannot exceed 200 characters"],
      },

      logoUrl: {
        type: String,
        trim: true,
        default: "",
        maxlength: [500, "Logo URL cannot exceed 500 characters"],
      },

      // Invoice preferences
      invoicePrefix: {
        type: String,
        trim: true,
        uppercase: true,
        default: "INV",
        maxlength: [10, "Invoice prefix cannot exceed 10 characters"],
      },

      defaultInvoiceNotes: {
        type: String,
        trim: true,
        default: "",
        maxlength: [1000, "Invoice notes cannot exceed 1000 characters"],
      },
    },
    {
      timestamps: true,
    },
  );

  // Validate state code and GSTIN consistency.
  businessSettingsSchema.pre("validate", function () {
    if (this.stateCode && !isValidIndiaStateCode(this.stateCode)) {
      this.invalidate("stateCode", "Invalid Indian GST state code");
    }

    if (this.gstin) {
      const gstStateCode = this.gstin.substring(0, 2);

      if (!this.stateCode) {
        this.invalidate(
          "stateCode",
          "State code is required when GSTIN is provided",
        );
      } else if (gstStateCode !== this.stateCode) {
        this.invalidate(
          "gstin",
          "GSTIN state code must match the business state code",
        );
      }
    }
  });

  const BusinessSettings = mongoose.model(
    "BusinessSettings",
    businessSettingsSchema,
  );

  module.exports = BusinessSettings;
