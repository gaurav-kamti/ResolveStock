const { z } = require("zod");

const { isValidIndiaStateCode } = require("../../utils/indiaStates");

const settingsFields = {
  businessName: z
    .string()
    .trim()
    .min(2, "Business name must contain at least 2 characters")
    .max(150, "Business name cannot exceed 150 characters"),

  legalName: z.string().trim().max(150).optional(),

  gstin: z
    .union([
      z
        .string()
        .trim()
        .toUpperCase()
        .regex(
          /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/,
          "Invalid GSTIN format",
        ),
      z.literal(""),
    ])
    .optional(),

  gstRegistrationType: z
    .enum(["regular", "composition", "unregistered"])
    .optional(),

  pan: z
    .union([
      z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, {
          message: "Invalid PAN format",
        }),
      z.literal(""),
    ])
    .optional(),

  state: z.string().trim().max(100).optional(),

  stateCode: z
    .union([
      z
        .string()
        .trim()
        .regex(/^\d{2}$/),
      z.literal(""),
    ])
    .refine(
      (code) => code === "" || isValidIndiaStateCode(code),
      "Invalid Indian GST state code",
    )
    .optional(),

  address: z.string().trim().max(300).optional(),

  city: z.string().trim().max(100).optional(),

  pincode: z
    .union([
      z
        .string()
        .trim()
        .regex(/^\d{6}$/),
      z.literal(""),
    ])
    .optional(),

  phone: z.string().trim().max(20).optional(),

  email: z
    .union([
      z.string().trim().email("Invalid email address").max(100),
      z.literal(""),
    ])
    .optional(),

  website: z
    .union([
      z.string().trim().url("Invalid website URL").max(200),
      z.literal(""),
    ])
    .optional(),

  logoUrl: z
    .union([z.string().trim().url("Invalid logo URL").max(500), z.literal("")])
    .optional(),

  invoicePrefix: z
    .string()
    .trim()
    .toUpperCase()
    .min(1)
    .max(10)
    .regex(
      /^[A-Z0-9-]+$/,
      "Invoice prefix can contain letters, numbers and hyphens",
    )
    .optional(),

  defaultInvoiceNotes: z.string().trim().max(1000).optional(),
};

// Validate GSTIN against state code during creation.
const validateGstinState = (data) => {
  if (!data.gstin) return true;

  return data.stateCode && data.gstin.substring(0, 2) === data.stateCode;
};

// Create settings.
const createSettingsSchema = z.object({
  body: z
    .object({
      businessName: settingsFields.businessName,
      legalName: settingsFields.legalName,
      gstin: settingsFields.gstin,
      gstRegistrationType: settingsFields.gstRegistrationType,
      pan: settingsFields.pan,
      state: settingsFields.state,
      stateCode: settingsFields.stateCode,
      address: settingsFields.address,
      city: settingsFields.city,
      pincode: settingsFields.pincode,
      phone: settingsFields.phone,
      email: settingsFields.email,
      website: settingsFields.website,
      logoUrl: settingsFields.logoUrl,
      invoicePrefix: settingsFields.invoicePrefix,
      defaultInvoiceNotes: settingsFields.defaultInvoiceNotes,
    })
    .refine(validateGstinState, {
      message: "GSTIN state code must match the business state code",
      path: ["gstin"],
    }),

  params: z.object({}),
  query: z.object({}),
});

// Update settings.
const updateSettingsSchema = z.object({
  body: z
    .object(
      Object.fromEntries(
        Object.entries(settingsFields).map(([key, schema]) => [
          key,
          schema.optional(),
        ]),
      ),
    )
    .refine((data) => Object.keys(data).length > 0, {
      message: "At least one field is required to update settings",
    }),

  params: z.object({}),
  query: z.object({}),
});

// Get settings.
const getSettingsSchema = z.object({
  body: z.object({}),
  params: z.object({}),
  query: z.object({}),
});

module.exports = {
  createSettingsSchema,
  updateSettingsSchema,
  getSettingsSchema,
};
