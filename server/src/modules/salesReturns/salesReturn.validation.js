const { z } = require("zod");

// Validate MongoDB ObjectId.
const objectIdSchema = z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid ID");

// Validate individual returned invoice items.
const salesReturnItemSchema = z.object({
  saleItemId: objectIdSchema,

  quantity: z
    .number()
    .finite()
    .positive()
    .refine(
      (value) => Math.abs(value * 1e6 - Math.round(value * 1e6)) < 1e-6,
      "Quantity cannot have more than 6 decimal places.",
    ),
});

// Create sales return validation.
const createSalesReturnSchema = z.object({
  body: z
    .object({
      sale: objectIdSchema,

      returnDate: z.iso.datetime({ offset: true }).optional(),

      items: z
        .array(salesReturnItemSchema)
        .min(1, "A sales return must contain at least one product"),

      reason: z
        .string()
        .trim()
        .max(500, "Return reason cannot exceed 500 characters")
        .optional()
        .default(""),

      notes: z
        .string()
        .trim()
        .max(1000, "Notes cannot exceed 1000 characters")
        .optional()
        .default(""),
    })
    .superRefine((data, ctx) => {
      // Prevent the same original invoice item from appearing twice.
      const saleItemIds = data.items.map((item) => item.saleItemId);

      if (new Set(saleItemIds).size !== saleItemIds.length) {
        ctx.addIssue({
          code: "custom",
          path: ["items"],
          message: "An invoice item cannot be selected more than once",
        });
      }
    }),

  params: z.object({}),
  query: z.object({}),
});

// Get sales return by ID.
const getSalesReturnByIdSchema = z.object({
  body: z.object({}),

  params: z.object({
    salesReturnId: objectIdSchema,
  }),

  query: z.object({}),
});

// Get sales returns with filters and pagination.
const getSalesReturnsSchema = z.object({
  body: z.object({}),
  params: z.object({}),

  query: z.object({
    page: z.coerce.number().int().min(1).default(1),

    limit: z.coerce.number().int().min(1).max(100).default(20),

    sale: objectIdSchema.optional(),

    customer: objectIdSchema.optional(),

    status: z.enum(["posted", "cancelled"]).optional(),

    search: z.string().trim().max(100).optional(),

    startDate: z.iso.date().optional(),

    endDate: z.iso.date().optional(),
  }),
});

// Cancel a sales return.
const cancelSalesReturnSchema = z.object({
  body: z.object({
    reason: z
      .string()
      .trim()
      .min(1, "Cancellation reason is required")
      .max(500, "Cancellation reason cannot exceed 500 characters"),
  }),

  params: z.object({
    salesReturnId: objectIdSchema,
  }),

  query: z.object({}),
});

module.exports = {
  createSalesReturnSchema,
  getSalesReturnByIdSchema,
  getSalesReturnsSchema,
  cancelSalesReturnSchema,
};
