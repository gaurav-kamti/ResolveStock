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

const {
  createVoucherSchema,
  getVouchersSchema,
  cancelVoucherSchema,
  applyAdvanceAdjustmentSchema,
} = require("../../src/modules/vouchers/voucher.validation");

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

  describe("Voucher Zod validation", () => {
    const parseCreateVoucher = (body) =>
      createVoucherSchema.safeParse({
        body,
        params: {},
        query: {},
      });

    const baseVoucher = {
      voucherType: "receipt",
      party: oid,
      amount: 100,
      paymentMethod: "cash",
      allocationMode: "advance",
    };

    const parseAdjustment = (body, voucherId = oid) =>
      applyAdvanceAdjustmentSchema.safeParse({
        body,
        params: { voucherId },
        query: {},
      });

    test("accepts valid Receipt and Payment advance vouchers", () => {
      expect(parseCreateVoucher(baseVoucher).success).toBe(true);

      expect(
        parseCreateVoucher({
          ...baseVoucher,
          voucherType: "payment",
        }).success,
      ).toBe(true);
    });

    test("accepts matching against_bill allocations for both voucher types", () => {
      const receipt = parseCreateVoucher({
        ...baseVoucher,
        amount: 100,
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "sales",
            documentId: oid,
            allocatedAmount: 100,
          },
        ],
      });

      const payment = parseCreateVoucher({
        ...baseVoucher,
        voucherType: "payment",
        amount: 100,
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "purchase",
            documentId: oid,
            allocatedAmount: 100,
          },
        ],
      });

      expect(receipt.success).toBe(true);
      expect(payment.success).toBe(true);
    });

    test.each([0, -1, NaN, Infinity, "100"])(
      "rejects invalid voucher amount %p",
      (amount) => {
        expect(
          parseCreateVoucher({
            ...baseVoucher,
            amount,
          }).success,
        ).toBe(false);
      },
    );

    test("requires allocations for against_bill mode", () => {
      expect(
        parseCreateVoucher({
          ...baseVoucher,
          allocationMode: "against_bill",
        }).success,
      ).toBe(false);
    });

    test.each(["advance", "on_account"])(
      "rejects manual allocations in %s mode",
      (allocationMode) => {
        expect(
          parseCreateVoucher({
            ...baseVoucher,
            allocationMode,
            allocations: [
              {
                documentType: "sales",
                documentId: oid,
                allocatedAmount: 100,
              },
            ],
          }).success,
        ).toBe(false);
      },
    );

    test("rejects wrong document types for Receipt and Payment vouchers", () => {
      const wrongReceipt = parseCreateVoucher({
        ...baseVoucher,
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "purchase",
            documentId: oid,
            allocatedAmount: 100,
          },
        ],
      });

      const wrongPayment = parseCreateVoucher({
        ...baseVoucher,
        voucherType: "payment",
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "sales",
            documentId: oid,
            allocatedAmount: 100,
          },
        ],
      });

      expect(wrongReceipt.success).toBe(false);
      expect(wrongPayment.success).toBe(false);
    });

    test("rejects duplicate document allocations", () => {
      const result = parseCreateVoucher({
        ...baseVoucher,
        amount: 100,
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "sales",
            documentId: oid,
            allocatedAmount: 50,
          },
          {
            documentType: "sales",
            documentId: oid,
            allocatedAmount: 50,
          },
        ],
      });

      expect(result.success).toBe(false);
    });

    test("rejects allocation totals that do not match voucher amount", () => {
      const result = parseCreateVoucher({
        ...baseVoucher,
        amount: 100,
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "sales",
            documentId: oid,
            allocatedAmount: 99,
          },
        ],
      });

      expect(result.success).toBe(false);
    });

    test("rejects invalid allocation amounts", () => {
      for (const allocatedAmount of [0, -1, NaN, Infinity, "100"]) {
        const result = parseCreateVoucher({
          ...baseVoucher,
          allocationMode: "against_bill",
          allocations: [
            {
              documentType: "sales",
              documentId: oid,
              allocatedAmount,
            },
          ],
        });

        expect(result.success).toBe(false);
      }
    });

    test("requires a cheque number for cheque payments", () => {
      const result = parseCreateVoucher({
        ...baseVoucher,
        voucherType: "payment",
        paymentMethod: "cheque",
      });

      expect(result.success).toBe(false);
    });

    test("accepts valid voucher listing filters", () => {
      const result = getVouchersSchema.safeParse({
        body: {},
        params: {},
        query: {
          page: "1",
          limit: "20",
          voucherType: "receipt",
          status: "posted",
          startDate: "2026-01-01",
          endDate: "2026-12-31",
        },
      });

      expect(result.success).toBe(true);
    });

    test("rejects invalid voucher listing dates", () => {
      const result = getVouchersSchema.safeParse({
        body: {},
        params: {},
        query: {
          startDate: "2026-13-45",
        },
      });

      expect(result.success).toBe(false);
    });

    test("accepts and trims a valid cancellation reason", () => {
      const result = cancelVoucherSchema.safeParse({
        body: { reason: "  Customer requested cancellation  " },
        params: { voucherId: oid },
        query: {},
      });

      expect(result.success).toBe(true);
      expect(result.data.body.reason).toBe("Customer requested cancellation");
    });

    test.each(["", "   ", "x".repeat(501)])(
      "rejects invalid cancellation reason",
      (reason) => {
        const result = cancelVoucherSchema.safeParse({
          body: { reason },
          params: { voucherId: oid },
          query: {},
        });

        expect(result.success).toBe(false);
      },
    );

    test("accepts a valid advance adjustment and defaults note to empty", () => {
      const result = parseAdjustment({
        documentId: oid,
        amount: 100,
      });

      expect(result.success).toBe(true);
      expect(result.data.body.note).toBe("");
    });

    test.each([0, -1, NaN, Infinity, "100"])(
      "rejects invalid adjustment amount %p",
      (amount) => {
        expect(
          parseAdjustment({
            documentId: oid,
            amount,
          }).success,
        ).toBe(false);
      },
    );

    test("rejects invalid adjustment document and voucher IDs", () => {
      expect(
        parseAdjustment({
          documentId: "invalid-id",
          amount: 100,
        }).success,
      ).toBe(false);

      expect(
        parseAdjustment(
          {
            documentId: oid,
            amount: 100,
          },
          "invalid-id",
        ).success,
      ).toBe(false);
    });

    test("rejects adjustment notes longer than 500 characters", () => {
      const result = parseAdjustment({
        documentId: oid,
        amount: 100,
        note: "x".repeat(501),
      });

      expect(result.success).toBe(false);
    });
  });
});
