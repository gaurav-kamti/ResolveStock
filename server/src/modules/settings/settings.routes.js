const express = require("express");

const validate = require("../../middleware/validate.middleware");
const { protect } = require("../auth/auth.middleware");

const {
  createSettingsSchema,
  updateSettingsSchema,
  getSettingsSchema,
} = require("./settings.validation");

const {
  getSettingsController,
  createSettingsController,
  updateSettingsController,
} = require("./settings.controller");

const router = express.Router();

// All settings routes require authentication.
router.use(protect);

// Get business settings.
router.get("/", validate(getSettingsSchema), getSettingsController);

// Create business settings.
router.post("/", validate(createSettingsSchema), createSettingsController);

// Update business settings.
router.patch("/", validate(updateSettingsSchema), updateSettingsController);

module.exports = router;
