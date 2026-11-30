const express = require("express");

const validate = require("../../middleware/validate.middleware");
const { protect } = require("../auth/auth.middleware");

const {
  createPurchaseReturnSchema,
  getPurchaseReturnsQuerySchema,
  getPurchaseReturnByIdSchema,
  cancelPurchaseReturnSchema,
} = require("./purchaseReturn.validation");

const {
  createPurchaseReturnController,
  getPurchaseReturnsController,
  getPurchaseReturnByIdController,
  cancelPurchaseReturnController,
} = require("./purchaseReturn.controller");

const router = express.Router();

// All purchase return routes require authentication.
router.use(protect);

// Create a purchase return.
router.post(
  "/",
  validate(createPurchaseReturnSchema),
  createPurchaseReturnController,
);

// Get all purchase returns.
router.get(
  "/",
  validate(getPurchaseReturnsQuerySchema),
  getPurchaseReturnsController,
);

// Get one purchase return.
router.get(
  "/:purchaseReturnId",
  validate(getPurchaseReturnByIdSchema),
  getPurchaseReturnByIdController,
);

// Cancel a posted purchase return.
router.patch(
  "/:purchaseReturnId/cancel",
  validate(cancelPurchaseReturnSchema),
  cancelPurchaseReturnController,
);

module.exports = router;
