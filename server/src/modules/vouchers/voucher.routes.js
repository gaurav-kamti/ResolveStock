const express = require("express");

const validate = require("../../middleware/validate.middleware");
const { protect } = require("../auth/auth.middleware");

const {
  createVoucherSchema,
  getVouchersSchema,
  getVoucherByIdSchema,
  cancelVoucherSchema,
  applyAdvanceAdjustmentSchema,
} = require("./voucher.validation");

const {
  createVoucherController,
  getVouchersController,
  getVoucherByIdController,
  cancelVoucherController,
  applyAdvanceAdjustmentController,
} = require("./voucher.controller");

const router = express.Router();

// All voucher routes require authentication.
router.use(protect);

// Get all vouchers.
router.get("/", validate(getVouchersSchema), getVouchersController);

// Get a single voucher by ID.
router.get(
  "/:voucherId",
  validate(getVoucherByIdSchema),
  getVoucherByIdController,
);

// Create a Payment or Receipt Voucher.
router.post("/", validate(createVoucherSchema), createVoucherController);

// Apply an existing advance against an invoice.
router.post(
  "/:voucherId/adjustments",
  validate(applyAdvanceAdjustmentSchema),
  applyAdvanceAdjustmentController,
);

// Cancel a Payment or Receipt Voucher.
router.patch(
  "/:voucherId/cancel",
  validate(cancelVoucherSchema),
  cancelVoucherController,
);

module.exports = router;
