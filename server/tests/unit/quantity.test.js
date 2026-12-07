const {
  QUANTITY_DECIMALS,
  INTERNAL_DECIMALS,
  INTERNAL_SCALE,
  MAX_QUANTITY,
  MAX_MICRO_UNITS,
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
} = require("../../src/utils/quantity");

describe("quantity utility", () => {
  describe("constants", () => {
    test("exposes expected precision and bounds", () => {
      expect(QUANTITY_DECIMALS).toBe(2);
      expect(INTERNAL_DECIMALS).toBe(6);
      expect(INTERNAL_SCALE).toBe(1_000_000);
      expect(MAX_QUANTITY).toBe(1_000_000);
      expect(MAX_MICRO_UNITS).toBe(1_000_000_000_000);
      expect(Number.isSafeInteger(MAX_MICRO_UNITS)).toBe(true);
    });
  });

  describe("isValidNewQuantity (strict 2-decimal input validation)", () => {
    test.each([1, 1.5, 1.25, 0.01, 0.07, 1.15, 8.2, 0.1 + 0.2, MAX_QUANTITY])(
      "accepts valid 2-decimal quantity: %p",
      (val) => {
        expect(isValidNewQuantity(val)).toBe(true);
      },
    );

    test.each([
      0,
      -1,
      -0.01,
      0.001,
      0.125,
      1.005,
      0.234567,
      1.234567,
      0.1234567,
      1e-10,
      MAX_QUANTITY + 0.01,
      Number.MAX_SAFE_INTEGER,
      NaN,
      Infinity,
      -Infinity,
      "1.25",
      "1",
      null,
      undefined,
      {},
    ])("rejects invalid quantity: %p", (val) => {
      expect(isValidNewQuantity(val)).toBe(false);
    });

    test("handles allowZero option for minimumStockLevel", () => {
      expect(isValidNewQuantity(0, { allowZero: false })).toBe(false);
      expect(isValidNewQuantity(0, { allowZero: true })).toBe(true);
      expect(isValidNewQuantity(-0.01, { allowZero: true })).toBe(false);
      expect(isValidNewQuantity(1.005, { allowZero: true })).toBe(false);
    });
  });

  describe("isValidInternalQuantity (legacy <= 6-decimal validation)", () => {
    test.each([0.01, 0.1 + 0.2, 1.005, 0.125, 0.234567, 1.234567, 0.000001])(
      "accepts up to 6 decimal places: %p",
      (val) => {
        expect(isValidInternalQuantity(val)).toBe(true);
      },
    );

    test.each([0, -0.01, 0.1234567, 0.0000001, MAX_QUANTITY + 1, NaN, Infinity, "0.5"])(
      "rejects >6 decimals or invalid values: %p",
      (val) => {
        expect(isValidInternalQuantity(val)).toBe(false);
      },
    );
  });

  describe("toMicroUnits and fromMicroUnits", () => {
    test("normalizes harmless IEEE-754 noise", () => {
      expect(toMicroUnits(0.1 + 0.2)).toBe(300_000);
      expect(fromMicroUnits(toMicroUnits(0.1 + 0.2))).toBe(0.3);
      expect(toMicroUnits(0.07)).toBe(70_000);
      expect(toMicroUnits(1.005)).toBe(1_005_000);
      expect(toMicroUnits(1.234567)).toBe(1_234_567);
      expect(toMicroUnits(999999.999999)).toBe(999_999_999_999);
      expect(toMicroUnits(999999.01 + 0.02)).toBe(999_999_030_000);
      expect(toMicroUnits(MAX_QUANTITY - 0.01 + 0.01)).toBe(MAX_MICRO_UNITS);
    });

    test("rejects genuine precision beyond 6 decimals", () => {
      expect(() => toMicroUnits(1.000000001)).toThrow(/6 decimal places/i);
      expect(() => toMicroUnits(0.1234567)).toThrow(/6 decimal places/i);
      expect(() => toMicroUnits(0.0000001)).toThrow(/6 decimal places/i);
      expect(() => toMicroUnits(999999.9999991)).toThrow(/6 decimal places/i);
      expect(() => toMicroUnits(999999.999999001)).toThrow(/6 decimal places/i);
      expect(() => toMicroUnits(999999.00000001)).toThrow(/6 decimal places/i);
      expect(isValidInternalQuantity(1.000000001)).toBe(false);
      expect(isValidInternalQuantity(999999.999999001)).toBe(false);
    });

    test("handles values immediately below, at, and above the tolerance boundary", () => {
      // Near scaled = 1e6, tolerance is ~3.55e-9; test just below and just above.
      const tolAtOne = getNoiseTolerance(1_000_000);
      const justBelow = 1 + (tolAtOne * 0.5) / INTERNAL_SCALE;
      const justAbove = 1 + (tolAtOne * 2) / INTERNAL_SCALE;
      expect(toMicroUnits(justBelow)).toBe(1_000_000);
      expect(() => toMicroUnits(justAbove)).toThrow(/6 decimal places/i);

      // Near 0, floor is 1e-9; test 1e-16 (below floor) vs 1e-14 (above floor: 1e-8 in micro-units).
      expect(toMicroUnits(1e-16)).toBe(0);
      expect(() => toMicroUnits(1e-14)).toThrow(/6 decimal places/i);
    });

    test("rejects NaN, Infinity, non-numbers, and out-of-range values", () => {
      expect(() => toMicroUnits(NaN)).toThrow();
      expect(() => toMicroUnits(Infinity)).toThrow();
      expect(() => toMicroUnits(-Infinity)).toThrow();
      expect(() => toMicroUnits("1.25")).toThrow();
      expect(() => toMicroUnits(MAX_QUANTITY + 0.01)).toThrow(/maximum limit/i);
      expect(() => toMicroUnits(Number.MAX_SAFE_INTEGER)).toThrow(/maximum limit/i);
      expect(() => toMicroUnits(-0.01)).toThrow(/negative/i);
    });

    test("supports negative values only when allowNegative=true", () => {
      expect(toMicroUnits(-1.25, { allowNegative: true })).toBe(-1_250_000);
      expect(fromMicroUnits(-1_250_000)).toBe(-1.25);
      expect(() => toMicroUnits(-(MAX_QUANTITY + 1), { allowNegative: true })).toThrow(
        /maximum limit/i,
      );
    });

    test("fromMicroUnits rejects unsafe integers and out-of-bounds micro-units", () => {
      expect(() => fromMicroUnits(1.5)).toThrow();
      expect(() => fromMicroUnits(MAX_MICRO_UNITS + 1)).toThrow();
      expect(() => fromMicroUnits(-(MAX_MICRO_UNITS + 1))).toThrow();
      expect(() => fromMicroUnits(Number.MAX_SAFE_INTEGER)).toThrow();
    });
  });

  describe("addQty, subQty, cmpQty", () => {
    test("addQty produces canonical float-noise-free sums", () => {
      expect(addQty(0.1, 0.2)).toBe(0.3);
      expect(addQty(1, 0.234567)).toBe(1.234567);
      expect(addQty(999_999.99, 0.01)).toBe(1_000_000);
    });

    test("addQty rejects overflow above MAX_QUANTITY", () => {
      expect(() => addQty(MAX_QUANTITY, 0.01)).toThrow(/maximum limit/i);
      expect(() => addQty(600_000, 400_000.01)).toThrow(/maximum limit/i);
    });

    test("addQty supports signed operands only when allowNegative=true", () => {
      expect(() => addQty(-1, 2)).toThrow(/negative/i);
      expect(addQty(-1.25, 2.5, { allowNegative: true })).toBe(1.25);
      expect(() => addQty(-2.5, 1.25, { allowNegative: false })).toThrow(/negative/i);
      expect(addQty(-2.5, 1.25, { allowNegative: true })).toBe(-1.25);
    });

    test("subQty produces exact differences and enforces non-negative by default", () => {
      expect(subQty(0.7, 0.6)).toBe(0.1);
      expect(subQty(1.234567, 1)).toBe(0.234567);
      expect(subQty(0.3, 0.3)).toBe(0);
      expect(() => subQty(0.1, 0.2)).toThrow(/negative/i);
      expect(subQty(0.1, 0.2, { allowNegative: true })).toBe(-0.1);
    });

    test("subQty rejects overflow when subtracting negative from large positive", () => {
      expect(() =>
        subQty(MAX_QUANTITY, -0.01, { allowNegative: true }),
      ).toThrow(/maximum limit/i);
    });

    test("cmpQty compares exact micro-unit values", () => {
      expect(cmpQty(0.1 + 0.2, 0.3)).toBe(0);
      expect(cmpQty(0.7 - 0.6, 0.1)).toBe(0);
      expect(cmpQty(0.234567, 0.234568)).toBe(-1);
      expect(cmpQty(0.234568, 0.234567)).toBe(1);
    });
  });

  describe("formatQuantity", () => {
    test("formats up to 6 decimals and trims trailing zeros", () => {
      expect(formatQuantity(1)).toBe("1");
      expect(formatQuantity(1.5)).toBe("1.5");
      expect(formatQuantity(1.25)).toBe("1.25");
      expect(formatQuantity(0.1 + 0.2)).toBe("0.3");
      expect(formatQuantity(0.234567)).toBe("0.234567");
    });
  });

  describe("Zod schemas", () => {
    test("quantitySchema enforces positive <= 2 decimals", () => {
      expect(quantitySchema.safeParse(1.25).success).toBe(true);
      expect(quantitySchema.safeParse(0.01).success).toBe(true);
      expect(quantitySchema.safeParse(0).success).toBe(false);
      expect(quantitySchema.safeParse(-1).success).toBe(false);
      expect(quantitySchema.safeParse(0.125).success).toBe(false);
      expect(quantitySchema.safeParse(1.005).success).toBe(false);
      expect(quantitySchema.safeParse("1.25").success).toBe(false);
      expect(quantitySchema.safeParse(MAX_QUANTITY + 1).success).toBe(false);
    });

    test("nonNegativeQuantitySchema allows 0 and rejects > 2 decimals", () => {
      expect(nonNegativeQuantitySchema.safeParse(0).success).toBe(true);
      expect(nonNegativeQuantitySchema.safeParse(2.5).success).toBe(true);
      expect(nonNegativeQuantitySchema.safeParse(-0.01).success).toBe(false);
      expect(nonNegativeQuantitySchema.safeParse(0.125).success).toBe(false);
    });

    test("legacyReturnQuantitySchema allows <= 6 decimals and rejects > 6", () => {
      expect(legacyReturnQuantitySchema.safeParse(0.234567).success).toBe(true);
      expect(legacyReturnQuantitySchema.safeParse(0.1234567).success).toBe(false);
      expect(legacyReturnQuantitySchema.safeParse(0).success).toBe(false);
    });
  });

  describe("unit-aware helpers", () => {
    test("getUnitMaxDecimals resolves pcs to 0 and others to 2", () => {
      expect(getUnitMaxDecimals({ normalizedSymbol: "pcs" })).toBe(0);
      expect(getUnitMaxDecimals({ symbol: "PCS" })).toBe(0);
      expect(getUnitMaxDecimals({ symbol: "kg" })).toBe(2);
      expect(getUnitMaxDecimals({ symbol: "pcs", maxDecimals: 2 })).toBe(2);
      expect(getUnitMaxDecimals({ symbol: "box", maxDecimals: 0 })).toBe(0);
    });

    test("isValidQuantityForUnit enforces whole numbers for pcs (0) and 2 decimals for kg (2)", () => {
      const pcs = { symbol: "pcs", maxDecimals: 0 };
      const kg = { symbol: "kg", maxDecimals: 2 };

      expect(isValidQuantityForUnit(1, pcs)).toBe(true);
      expect(isValidQuantityForUnit(1.5, pcs)).toBe(false);
      expect(isValidQuantityForUnit(0, pcs, { allowZero: true })).toBe(true);

      expect(isValidQuantityForUnit(1.25, kg)).toBe(true);
      expect(isValidQuantityForUnit(1.234, kg)).toBe(false);
    });

    test("assertValidQuantityForUnit throws 400 ApiError on invalid unit precision", () => {
      expect(() =>
        assertValidQuantityForUnit(1.5, { symbol: "pcs", maxDecimals: 0 }),
      ).toThrow(/whole number/i);
      expect(() =>
        assertValidQuantityForUnit(1.234, { symbol: "kg", maxDecimals: 2 }),
      ).toThrow(/2 decimal places/i);
    });
  });
});
