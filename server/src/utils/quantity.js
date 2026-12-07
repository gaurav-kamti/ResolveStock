const { z } = require("zod");
const ApiError = require("./ApiError");

/**
 * Maximum decimal places allowed for newly submitted user quantities.
 * Used for input validation only; never used to round stored legacy data.
 */
const QUANTITY_DECIMALS = 2;

/**
 * Internal arithmetic scale (micro-units, 6 decimal places).
 * Confirmed safe against historical data (0 records exceed 6 decimals).
 */
const INTERNAL_DECIMALS = 6;
const INTERNAL_SCALE = 10 ** INTERNAL_DECIMALS; // 1_000_000
const NEW_QUANTITY_STEP_MICRO = 10 ** (INTERNAL_DECIMALS - QUANTITY_DECIMALS); // 10_000

/**
 * Business upper bound per line item or stock balance: 1,000,000 units.
 *
 * Justification:
 * - Pieces/packs/boxes: 1,000,000 units per single line/balance is well above SME volumes.
 * - Grams/millilitres: 1,000,000 g = 1,000 kg (1 metric ton); 1,000,000 ml = 1,000 L.
 * - Precision safety: MAX_MICRO_UNITS = 1e12 is 9,000x below Number.MAX_SAFE_INTEGER (~9.007e15),
 *   and IEEE-754 representation noise on (value * 1e6) is <= ~4.4e-4, cleanly separated
 *   from genuine 7+ decimal inputs (>= 0.01 in micro-unit space).
 */
const MAX_QUANTITY = 1_000_000;
const MAX_MICRO_UNITS = MAX_QUANTITY * INTERNAL_SCALE; // 1e12

/**
 * Magnitude-aware tolerance for normalizing harmless IEEE-754 representation noise
 * while rejecting genuine >6-decimal precision across the [0, MAX_QUANTITY] range.
 *
 * Derivation:
 * - A 6-decimal literal rounded to IEEE-754 Number has <= 0.5 ULP error, plus <= 0.5 ULP
 *   from `* INTERNAL_SCALE`, plus ~1 ULP for a 1-step float op like `0.1 + 0.2` (total <= 3 ULPs).
 * - At 0.1 + 0.2 (scaled ~3e5): tolerance = 3 * 6.66e-11 ~ 2.0e-10 > noise (5.82e-11) -> accepted.
 * - At 1.000000001 (scaled ~1e6): tolerance ~ 6.66e-10 << diff (1e-3) -> rejected.
 * - At 999999.999999001 (scaled ~1e12): tolerance ~ 6.66e-4 < diff (~1.10e-3) -> rejected.
 *
 * Mathematical limit of JS Number:
 * At ~1e6, 1 ULP is 2^-32 (~2.33e-10), so 10th-decimal perturbations (<= 1.16e-10,
 * e.g. 999999.9999990001) collide bit-for-bit with 999999.999999 after JSON.parse/Number
 * conversion. A strict 6-decimal guarantee at arbitrary precision would require validating
 * the raw decimal string before Number conversion.
 */
const BASE_NOISE_FLOOR = 1e-9;
const NOISE_ULP_MULTIPLIER = 3;

const getNoiseTolerance = (scaled) =>
  Math.max(BASE_NOISE_FLOOR, Math.abs(scaled) * Number.EPSILON * NOISE_ULP_MULTIPLIER);

/**
 * Convert a finite numeric quantity into exact integer micro-units (1e-6).
 * Rejects NaN, Infinity, out-of-range values, negative values (unless allowNegative=true),
 * and genuine quantities with more than 6 decimal places.
 */
const toMicroUnits = (value, { allowNegative = false } = {}) => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ApiError(400, "Quantity must be a valid finite number.");
  }

  if (!allowNegative && value < 0) {
    throw new ApiError(400, "Quantity cannot be negative.");
  }

  if (Math.abs(value) > MAX_QUANTITY) {
    throw new ApiError(
      400,
      `Quantity cannot exceed maximum limit of ${MAX_QUANTITY}.`,
    );
  }

  const scaled = value * INTERNAL_SCALE;
  const rounded = Math.round(scaled);

  if (!Number.isSafeInteger(rounded) || Math.abs(rounded) > MAX_MICRO_UNITS) {
    throw new ApiError(
      400,
      `Quantity cannot exceed maximum limit of ${MAX_QUANTITY}.`,
    );
  }

  const noiseTolerance = getNoiseTolerance(scaled);

  if (Math.abs(scaled - rounded) > noiseTolerance) {
    throw new ApiError(
      400,
      `Quantity cannot have more than ${INTERNAL_DECIMALS} decimal places.`,
    );
  }

  return rounded === 0 ? 0 : rounded;
};

/**
 * Convert integer micro-units back to a canonical JS number.
 */
const fromMicroUnits = (micro) => {
  if (
    typeof micro !== "number" ||
    !Number.isSafeInteger(micro) ||
    Math.abs(micro) > MAX_MICRO_UNITS
  ) {
    throw new ApiError(
      400,
      `Quantity micro-units out of safe bounds: ${micro}.`,
    );
  }

  const value = micro / INTERNAL_SCALE;
  return value === 0 ? 0 : value;
};

/**
 * Check whether a value is a valid internal/legacy quantity (<= 6 decimal places).
 */
const isValidInternalQuantity = (value, { allowZero = false } = {}) => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return false;
  }

  if (allowZero ? value < 0 : value <= 0) {
    return false;
  }

  if (value > MAX_QUANTITY) {
    return false;
  }

  try {
    const micro = toMicroUnits(value);
    return allowZero ? micro >= 0 : micro > 0;
  } catch {
    return false;
  }
};

/**
 * Check whether a value is a valid newly submitted quantity (<= 2 decimal places).
 * Never silently rounds invalid input.
 */
const isValidNewQuantity = (value, { allowZero = false } = {}) => {
  if (!isValidInternalQuantity(value, { allowZero })) {
    return false;
  }

  const micro = toMicroUnits(value);
  return micro % NEW_QUANTITY_STEP_MICRO === 0;
};

/**
 * Resolve the allowed input decimal places (0 or 2) for a Unit document.
 * Falls back to symbol check so pre-existing Unit records without maxDecimals
 * still treat "pcs" as 0 decimals and all other units as 2 decimals.
 */
const getUnitMaxDecimals = (unit) => {
  if (unit && (unit.maxDecimals === 0 || unit.maxDecimals === 2)) {
    return unit.maxDecimals;
  }

  const symbol =
    unit?.normalizedSymbol ?? unit?.symbol?.trim().toLowerCase() ?? "";

  return symbol === "pcs" ? 0 : QUANTITY_DECIMALS;
};

/**
 * Check whether a newly submitted quantity is valid for a specific unit
 * (whole numbers only when maxDecimals === 0; up to 2 decimals when maxDecimals === 2).
 */
const isValidQuantityForUnit = (
  value,
  unitOrMaxDecimals,
  { allowZero = false } = {},
) => {
  if (!isValidNewQuantity(value, { allowZero })) {
    return false;
  }

  const maxDecimals =
    typeof unitOrMaxDecimals === "number"
      ? unitOrMaxDecimals
      : getUnitMaxDecimals(unitOrMaxDecimals);

  if (maxDecimals === 0) {
    return toMicroUnits(value) % INTERNAL_SCALE === 0;
  }

  return maxDecimals === QUANTITY_DECIMALS;
};

/**
 * Assert that a newly submitted quantity satisfies the unit's decimal rule,
 * throwing ApiError(400) if invalid.
 */
const assertValidQuantityForUnit = (
  value,
  unit,
  { allowZero = false, label = "Quantity" } = {},
) => {
  const maxDecimals = getUnitMaxDecimals(unit);

  if (!isValidQuantityForUnit(value, maxDecimals, { allowZero })) {
    if (maxDecimals === 0) {
      const unitLabel = unit?.symbol || unit?.name || "pcs";
      throw new ApiError(
        400,
        `${label} must be a whole number for unit "${unitLabel}".`,
      );
    }

    throw new ApiError(
      400,
      `${label} cannot have more than ${maxDecimals} decimal places.`,
    );
  }
};

/**
 * Add two quantities in exact micro-units, validating both inputs and the result.
 * Returns a canonical number via fromMicroUnits().
 */
const addQty = (a, b, { allowNegative = false } = {}) => {
  const microA = toMicroUnits(a, { allowNegative });
  const microB = toMicroUnits(b, { allowNegative });
  const sumMicro = microA + microB;

  if (
    !Number.isSafeInteger(sumMicro) ||
    Math.abs(sumMicro) > MAX_MICRO_UNITS
  ) {
    throw new ApiError(
      400,
      `Resulting quantity exceeds maximum limit of ${MAX_QUANTITY}.`,
    );
  }

  if (!allowNegative && sumMicro < 0) {
    throw new ApiError(400, "Resulting quantity cannot be negative.");
  }

  return fromMicroUnits(sumMicro);
};

/**
 * Subtract b from a in exact micro-units, validating both inputs and the result.
 * Enforces a non-negative result by default; negative results are only returned
 * when allowNegative=true is explicitly passed.
 */
const subQty = (a, b, { allowNegative = false } = {}) => {
  const microA = toMicroUnits(a, { allowNegative });
  const microB = toMicroUnits(b, { allowNegative });
  const diffMicro = microA - microB;

  if (
    !Number.isSafeInteger(diffMicro) ||
    Math.abs(diffMicro) > MAX_MICRO_UNITS
  ) {
    throw new ApiError(
      400,
      `Resulting quantity exceeds maximum limit of ${MAX_QUANTITY}.`,
    );
  }

  if (!allowNegative && diffMicro < 0) {
    throw new ApiError(400, "Resulting quantity cannot be negative.");
  }

  return fromMicroUnits(diffMicro);
};

/**
 * Compare two quantities in exact micro-units.
 * Returns -1 if a < b, 0 if a === b, 1 if a > b.
 */
const cmpQty = (a, b, { allowNegative = false } = {}) => {
  const microA = toMicroUnits(a, { allowNegative });
  const microB = toMicroUnits(b, { allowNegative });

  if (microA < microB) return -1;
  if (microA > microB) return 1;
  return 0;
};

/**
 * Format a stored quantity up to 6 decimal places, trimming trailing zeros.
 * Preserves legacy >2-decimal values without truncation.
 */
const formatQuantity = (value) => {
  const micro = toMicroUnits(value, { allowNegative: true });
  const canonical = fromMicroUnits(micro);
  return Number(canonical.toFixed(INTERNAL_DECIMALS)).toString();
};

/**
 * Shared Zod schema for positive newly submitted quantities (max 2 decimals).
 */
const quantitySchema = z
  .number({ message: "Quantity must be a valid number" })
  .finite("Quantity must be a valid number")
  .positive("Quantity must be greater than zero")
  .max(MAX_QUANTITY, `Quantity cannot exceed ${MAX_QUANTITY}`)
  .refine(
    (value) => isValidNewQuantity(value),
    `Quantity cannot have more than ${QUANTITY_DECIMALS} decimal places.`,
  );

/**
 * Shared Zod schema for non-negative newly submitted quantities (e.g. minimumStockLevel).
 */
const nonNegativeQuantitySchema = z
  .number({ message: "Quantity must be a valid number" })
  .finite("Quantity must be a valid number")
  .min(0, "Quantity cannot be negative")
  .max(MAX_QUANTITY, `Quantity cannot exceed ${MAX_QUANTITY}`)
  .refine(
    (value) => isValidNewQuantity(value, { allowZero: true }),
    `Quantity cannot have more than ${QUANTITY_DECIMALS} decimal places.`,
  );

/**
 * Zod schema for return endpoints where the service enforces <= 2 decimals
 * unless the requested quantity exactly equals a remaining legacy (>2 decimal) balance.
 */
const legacyReturnQuantitySchema = z
  .number({ message: "Quantity must be a valid number" })
  .finite("Quantity must be a valid number")
  .positive("Quantity must be greater than zero")
  .max(MAX_QUANTITY, `Quantity cannot exceed ${MAX_QUANTITY}`)
  .refine(
    (value) => isValidInternalQuantity(value),
    `Quantity cannot have more than ${INTERNAL_DECIMALS} decimal places.`,
  );

module.exports = {
  QUANTITY_DECIMALS,
  INTERNAL_DECIMALS,
  INTERNAL_SCALE,
  MAX_QUANTITY,
  MAX_MICRO_UNITS,
  BASE_NOISE_FLOOR,
  NOISE_ULP_MULTIPLIER,
  getNoiseTolerance,
  toMicroUnits,
  fromMicroUnits,
  isValidInternalQuantity,
  isValidNewQuantity,
  getUnitMaxDecimals,
  isValidQuantityForUnit,
  assertValidQuantityForUnit,
  addQty,
  subQty,
  cmpQty,
  formatQuantity,
  quantitySchema,
  nonNegativeQuantitySchema,
  legacyReturnQuantitySchema,
};
