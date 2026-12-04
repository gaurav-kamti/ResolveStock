const { z } = require("zod");

const { isValidIndiaStateCode } = require("../../utils/indiaStates");

// Validate MongoDB ObjectId.
const objectIdSchema = z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid ID");

// Validate Indian GST state code.
const stateCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{2}$/, "State code must contain exactly 2 digits")
  .refine(isValidIndiaStateCode, "Invalid Indian GST state code");

// Validate individual sales invoice items.
const saleItemSchema = z.object({
  product: objectIdSchema,

  quantity: z
    .number()
    .finite("Quantity must be a valid number")
    .positive("Quantity must be greater than zero")
    .refine(
      (value) => Math.abs(value * 1e6 - Math.round(value * 1e6)) < 1e-6,
      "Quantity cannot have more than 6 decimal places.",
    ),

  unitPrice: z
    .number()
    .finite("Unit price must be a valid number")
    .min(0, "Unit price cannot be negative")
    .optional(),

  discountAmount: z
    .number()
    .finite("Discount must be a valid number")
    .min(0, "Discount cannot be negative")
    .default(0),

  gstRate: z
    .number()
    .finite("GST rate must be a valid number")
    .min(0, "GST rate cannot be negative")
    .max(100, "GST rate cannot exceed 100")
    .optional(),
});

// Create sales invoice validation.
const createSaleSchema = z.object({
  body: z.object({
    customer: objectIdSchema,

    invoiceDate: z.iso.datetime({ offset: true }).optional(),

    // Optional override when the place of supply differs
    // from the customer's registered state.
    placeOfSupplyStateCode: stateCodeSchema.optional(),

    items: z
      .array(saleItemSchema)
      .min(1, "A sales invoice must contain at least one product"),

    notes: z
      .string()
      .trim()
      .max(1000, "Notes cannot exceed 1000 characters")
      .optional()
      .default(""),
  }),

  params: z.object({}),
  query: z.object({}),
});

// Get sale by ID.
const getSaleByIdSchema = z.object({
  body: z.object({}),
  params: z.object({
    saleId: objectIdSchema,
  }),
  query: z.object({}),
});

// Get sales with filters and pagination.
const getSalesSchema = z.object({
  body: z.object({}),
  params: z.object({}),
  query: z.object({
    page: z.coerce.number().int().min(1).default(1),

    limit: z.coerce.number().int().min(1).max(100).default(20),

    customer: objectIdSchema.optional(),

    status: z.enum(["draft", "completed", "cancelled"]).optional(),

    search: z.string().trim().max(100).optional(),

    startDate: z.iso.date().optional(),

    endDate: z.iso.date().optional(),
  }),
});

// Complete a draft sales invoice.
const completeSaleSchema = z.object({
  body: z.object({}),
  params: z.object({
    saleId: objectIdSchema,
  }),
  query: z.object({}),
});

// Cancel a sales invoice.
const cancelSaleSchema = z.object({
  body: z.object({
    reason: z
      .string()
      .trim()
      .max(500, "Cancellation reason cannot exceed 500 characters")
      .optional()
      .default(""),
  }),
  params: z.object({
    saleId: objectIdSchema,
  }),
  query: z.object({}),
});

module.exports = {
  createSaleSchema,
  getSaleByIdSchema,
  getSalesSchema,
  completeSaleSchema,
  cancelSaleSchema,
};
