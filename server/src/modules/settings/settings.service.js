const BusinessSettings = require("./models/businessSettings.model");

const ApiError = require("../../utils/ApiError");

const {
  getIndiaStateByCode,
  isValidIndiaStateCode,
} = require("../../utils/indiaStates");

const PROFILE_KEY = "default";

// Validate the complete business profile.
const validateBusinessProfile = (data) => {
  const registrationType = data.gstRegistrationType || "unregistered";

  const validTypes = ["regular", "composition", "unregistered"];

  if (!validTypes.includes(registrationType)) {
    throw new ApiError(400, "Invalid GST registration type");
  }

  if (data.stateCode && !isValidIndiaStateCode(data.stateCode)) {
    throw new ApiError(400, "Invalid Indian GST state code");
  }

  // Ensure the state name matches the selected state code.
  if (data.stateCode && data.state) {
    const state = getIndiaStateByCode(data.stateCode);

    if (state.name.toLowerCase() !== data.state.trim().toLowerCase()) {
      throw new ApiError(
        400,
        "Business state name does not match its state code",
      );
    }
  }

  // Registered businesses must provide a GSTIN.
  if (registrationType === "regular" || registrationType === "composition") {
    if (!data.gstin) {
      throw new ApiError(400, "GSTIN is required for this registration type");
    }
  }

  // Unregistered businesses must not provide a GSTIN.
  if (registrationType === "unregistered" && data.gstin) {
    throw new ApiError(400, "GSTIN is not allowed for unregistered businesses");
  }

  if (data.gstin) {
    if (!data.stateCode) {
      throw new ApiError(
        400,
        "Business state code is required when GSTIN is provided",
      );
    }

    if (data.gstin.substring(0, 2) !== data.stateCode) {
      throw new ApiError(
        400,
        "GSTIN state code must match the business state code",
      );
    }

    // GSTIN contains the business PAN in positions 3 to 12.
    if (data.pan && data.gstin.substring(2, 12) !== data.pan) {
      throw new ApiError(400, "PAN must match the PAN contained in the GSTIN");
    }
  }
};

// Get the existing business profile.
const getBusinessSettings = async () => {
  const settings = await BusinessSettings.findOne({
    profileKey: PROFILE_KEY,
  });

  return settings;
};

// Create the business profile for the first time.
const createBusinessSettings = async (settingsData) => {
  const existingSettings = await BusinessSettings.findOne({
    profileKey: PROFILE_KEY,
  });

  if (existingSettings) {
    throw new ApiError(409, "Business settings already exist");
  }

  const data = {
    ...settingsData,
    profileKey: PROFILE_KEY,
    gstRegistrationType: settingsData.gstRegistrationType || "unregistered",
  };

  validateBusinessProfile(data);

  try {
    const settings = await BusinessSettings.create(data);

    return settings;
  } catch (error) {
    if (error.code === 11000) {
      throw new ApiError(409, "Business settings already exist");
    }

    throw error;
  }
};

// Update the existing business profile.
const updateBusinessSettings = async (settingsData) => {
  const settings = await BusinessSettings.findOne({
    profileKey: PROFILE_KEY,
  });

  if (!settings) {
    throw new ApiError(404, "Business settings not found");
  }

  // Merge existing values with submitted values.
  const updatedData = {
    ...settings.toObject(),
    gstRegistrationType: settings.gstRegistrationType || "unregistered",
    ...settingsData,
  };

  // Validate the complete profile.
  validateBusinessProfile(updatedData);

  // Apply updates.
  Object.assign(settings, settingsData);

  // Migrate older settings documents to the new default.
  if (!settings.gstRegistrationType) {
    settings.gstRegistrationType = "unregistered";
  }

  await settings.save();

  return settings;
};

module.exports = {
  getBusinessSettings,
  createBusinessSettings,
  updateBusinessSettings,
};
