const { MAX_QUANTITY } = require("../../src/utils/quantity");
const { createSaleSchema } = require("../../src/modules/sales/sale.validation");
const {
  createPurchaseSchema,
} = require("../../src/modules/purchases/purchase.validation");
const {
  createPurchaseReturnSchema,
} = require("../../src/modules/purchaseReturns/purchaseReturn.validation");
const {
  createMovementSchema,
} = require("../../src/modules/inventory/inventory.validation");
const {
  createProductSchema,
  updateProductSchema,
} = require("../../src/modules/products/product.validation");
const {
  createSalesReturnSchema,
} = require("../../src/modules/salesReturns/salesReturn.validation");

const oid = "507f1f77bcf86cd799439011";

const validValues = [1, 1.5, 1.25, 0.01];
const invalidPositiveValues = [
  0,
  -0.01,
  0.001,
  0.125,
  1.005,
  0.234567,
  NaN,
  Infinity,
  "1.25",
  MAX_QUANTITY + 0.01,
];

describe("Module Zod quantity validation (Phase 4)", () => {
  describe("createSaleSchema", () => {
    const parseSale = (qty) =>
      createSaleSchema.safeParse({
        body: { customer: oid, items: [{ product: oid, quantity: qty }] },
        params: {},
        query: {},
      });

    test.each(validValues)("accepts valid quantity %p", (qty) => {
      expect(parseSale(qty).success).toBe(true);
    });

    test.each(invalidPositiveValues)("rejects invalid quantity %p", (qty) => {
      expect(parseSale(qty).success).toBe(false);
    });
  });

  describe("createPurchaseSchema", () => {
    const parsePurchase = (qty) =>
      createPurchaseSchema.safeParse({
        body: {
          supplier: oid,
          taxType: "not_applicable",
          items: [{ product: oid, quantity: qty, unitPrice: 100 }],
        },
        params: {},
        query: {},
      });

    test.each(validValues)("accepts valid quantity %p", (qty) => {
      expect(parsePurchase(qty).success).toBe(true);
    });

    test.each(invalidPositiveValues)("rejects invalid quantity %p", (qty) => {
      expect(parsePurchase(qty).success).toBe(false);
    });
  });

  describe("createPurchaseReturnSchema", () => {
    const parsePurchaseReturn = (qty) =>
      createPurchaseReturnSchema.safeParse({
        body: {
          purchase: oid,
          items: [{ purchaseItemId: oid, quantity: qty }],
        },
      });

    test.each(validValues)("accepts valid quantity %p", (qty) => {
      expect(parsePurchaseReturn(qty).success).toBe(true);
    });

    test.each(invalidPositiveValues)("rejects invalid quantity %p", (qty) => {
      expect(parsePurchaseReturn(qty).success).toBe(false);
    });
  });

  describe("createMovementSchema (inventory opening & adjustments)", () => {
    const parseMovement = (type, qty) =>
      createMovementSchema.safeParse({
        body: { product: oid, type, quantity: qty },
        params: {},
        query: {},
      });

    test.each(["opening", "adjustment_in", "adjustment_out"])(
      "enforces <= 2 decimals for %s",
      (type) => {
        for (const qty of validValues) {
          expect(parseMovement(type, qty).success).toBe(true);
        }
        for (const qty of invalidPositiveValues) {
          expect(parseMovement(type, qty).success).toBe(false);
        }
      },
    );
  });

  describe("createProductSchema & updateProductSchema (minimumStockLevel)", () => {
    const parseCreate = (minStock) =>
      createProductSchema.safeParse({
        body: {
          name: "Test Item",
          sku: "SKU-001",
          category: oid,
          unit: oid,
          purchasePrice: 50,
          sellingPrice: 80,
          minimumStockLevel: minStock,
        },
        params: {},
        query: {},
      });

    const parseUpdate = (minStock) =>
      updateProductSchema.safeParse({
        body: { minimumStockLevel: minStock },
        params: { id: oid },
        query: {},
      });

    test.each([0, ...validValues])(
      "accepts non-negative <= 2-decimal minimumStockLevel %p in create and update",
      (minStock) => {
        expect(parseCreate(minStock).success).toBe(true);
        expect(parseUpdate(minStock).success).toBe(true);
      },
    );

    test.each(invalidPositiveValues.filter((v) => v !== 0))(
      "rejects invalid minimumStockLevel %p in create and update",
      (minStock) => {
        expect(parseCreate(minStock).success).toBe(false);
        expect(parseUpdate(minStock).success).toBe(false);
      },
    );
  });

  describe("createSalesReturnSchema (Phase 3 legacy preliminary check preserved)", () => {
    const parseSalesReturn = (qty) =>
      createSalesReturnSchema.safeParse({
        body: { sale: oid, items: [{ saleItemId: oid, quantity: qty }] },
        params: {},
        query: {},
      });

    test("preserves preliminary <= 6-decimal acceptance so service can authorize exact legacy remainder", () => {
      expect(parseSalesReturn(0.234567).success).toBe(true);
      expect(parseSalesReturn(1.25).success).toBe(true);
      expect(parseSalesReturn(0.1234567).success).toBe(false);
      expect(parseSalesReturn(0).success).toBe(false);
    });
  });
});
