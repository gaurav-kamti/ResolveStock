const express = require("express");

const validate = require("../../middleware/validate.middleware");
const { protect } = require("../auth/auth.middleware");

const {
  createSaleSchema,
  completeSaleSchema,
  cancelSaleSchema,
  getSalesSchema,
  getSaleByIdSchema,
} = require("./sale.validation");

const {
  createSaleController,
  completeSaleController,
  cancelSaleController,
  getSalesController,
  getSaleByIdController,
} = require("./sale.controller");

const router = express.Router();

// All sales routes require authentication.
router.use(protect);

// Create a draft sales invoice.
router.post("/", validate(createSaleSchema), createSaleController);

// Get all sales invoices.
router.get("/", validate(getSalesSchema), getSalesController);

// Get one sales invoice.
router.get("/:saleId", validate(getSaleByIdSchema), getSaleByIdController);

// Complete a draft sales invoice.
router.patch(
  "/:saleId/complete",
  validate(completeSaleSchema),
  completeSaleController,
);

// Cancel a completed sales invoice.
router.patch(
  "/:saleId/cancel",
  validate(cancelSaleSchema),
  cancelSaleController,
);

module.exports = router;
