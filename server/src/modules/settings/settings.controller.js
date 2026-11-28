const {
  getBusinessSettings,
  createBusinessSettings,
  updateBusinessSettings,
} = require("./settings.service");

// Get business settings.
const getSettingsController = async (req, res) => {
  const settings = await getBusinessSettings();

  return res.status(200).json({
    success: true,
    message: settings
      ? "Business settings fetched successfully."
      : "Business settings have not been configured yet.",
    data: settings,
  });
};

// Create business settings.
const createSettingsController = async (req, res) => {
  const settings = await createBusinessSettings(req.body);

  return res.status(201).json({
    success: true,
    message: "Business settings created successfully.",
    data: settings,
  });
};

// Update business settings.
const updateSettingsController = async (req, res) => {
  const settings = await updateBusinessSettings(req.body);

  return res.status(200).json({
    success: true,
    message: "Business settings updated successfully.",
    data: settings,
  });
};

module.exports = {
  getSettingsController,
  createSettingsController,
  updateSettingsController,
};
