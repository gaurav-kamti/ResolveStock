const { z } = require("zod");

// Validate MongoDB ObjectId.
const objectIdSchema = z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid ID");

// Validate individual returned purchase items.
const purchaseReturnItemSchema = z.object({
  purchaseItemId: objectIdSchema,

  quantity: z
    .number()
    .finite("Return quantity must be a valid number")
    .positive("Return quantity must be greater than zero"),
});

// Create Purchase Return.
const createPurchaseReturnSchema = z.object({
  body: z.object({
    purchase: objectIdSchema,

    returnDate: z.iso.datetime({ offset: true }).optional(),

    items: z
      .array(purchaseReturnItemSchema)
      .min(1, "At least one returned product is required"),

    reason: z.string().trim().max(500).optional(),

    notes: z.string().trim().max(1000).optional(),
  }),
});

// Validate Purchase Return ID parameter.
const getPurchaseReturnByIdSchema = z.object({
  params: z.object({
    purchaseReturnId: objectIdSchema,
  }),
});

// Get Purchase Returns with filters and pagination.
const getPurchaseReturnsQuerySchema = z
  .object({
    query: z.object({
      page: z.coerce.number().int().min(1).default(1),

      limit: z.coerce.number().int().min(1).max(100).default(20),

      purchase: objectIdSchema.optional(),

      supplier: objectIdSchema.optional(),

      status: z.enum(["posted", "cancelled"]).optional(),

      search: z.string().trim().max(100).optional(),

      startDate: z.iso.datetime({ offset: true }).optional(),

      endDate: z.iso.datetime({ offset: true }).optional(),
    }),
  })
  .superRefine((data, ctx) => {
    const { startDate, endDate } = data.query;

    if (startDate && endDate && new Date(endDate) < new Date(startDate)) {
      ctx.addIssue({
        code: "custom",
        path: ["query", "endDate"],
        message: "End date cannot be earlier than start date",
      });
    }
  });

// Cancel Purchase Return.
const cancelPurchaseReturnSchema = z.object({
  params: z.object({
    purchaseReturnId: objectIdSchema,
  }),

  body: z.object({
    reason: z
      .string()
      .trim()
      .min(3, "Cancellation reason must contain at least 3 characters")
      .max(500),
  }),
});

module.exports = {
  createPurchaseReturnSchema,
  getPurchaseReturnsQuerySchema,
  getPurchaseReturnByIdSchema,
  cancelPurchaseReturnSchema,
};
