const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const User = require("../../src/modules/auth/models/user.model");
const Category = require("../../src/modules/categories/models/category.model");
const Unit = require("../../src/modules/units/models/unit.model");
const Party = require("../../src/modules/parties/models/party.model");
const Product = require("../../src/modules/products/models/product.model");
const Stock = require("../../src/modules/inventory/models/stock.model");
const StockMovement = require("../../src/modules/inventory/models/stockMovement.model");
const Purchase = require("../../src/modules/purchases/models/purchase.model");
const PurchaseReturn = require("../../src/modules/purchaseReturns/models/purchaseReturn.model");
const Voucher = require("../../src/modules/vouchers/models/voucher.model");

const {
  createPurchase,
  receivePurchase,
} = require("../../src/modules/purchases/purchase.service");
const {
  createPurchaseReturn,
  cancelPurchaseReturn,
} = require("../../src/modules/purchaseReturns/purchaseReturn.service");
const {
  createPaymentVoucher,
  applyAdvanceAdjustment,
} = require("../../src/modules/vouchers/voucher.service");

describe("Purchase Return service integration tests (Phase 6)", () => {
  let replSet;
  let user;
  let supplier;
  let product;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    await mongoose.connect(replSet.getUri());

    user = await User.create({
      name: "PR Admin",
      email: "pr-test@resolvestock.test",
      password: "hashed-password",
      role: "admin",
    });
    const category = await Category.create({ name: "PR Cat" });
    const unit = await Unit.create({ name: "Kilogram", symbol: "kg" });
    supplier = await Party.create({
      name: "PR Supp",
      type: "supplier",
      payableBalance: 0,
      receivableBalance: 0,
    });
    product = await Product.create({
      name: "Wheat",
      sku: "WHEAT-1",
      category: category._id,
      unit: unit._id,
      purchasePrice: 50,
      sellingPrice: 70,
    });
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
    if (replSet) await replSet.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      Stock.deleteMany({}),
      StockMovement.deleteMany({}),
      Purchase.deleteMany({}),
      PurchaseReturn.deleteMany({}),
      Voucher.deleteMany({}),
    ]);
    await Party.findByIdAndUpdate(supplier._id, {
      payableBalance: 0,
      receivableBalance: 0,
    });
  });

  const seedReceivedPurchase = async (quantity, unitPrice = 100) => {
    const draft = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity, unitPrice }],
      createdBy: user._id,
    });
    return receivePurchase({ purchaseId: draft._id, performedBy: user._id });
  };

  test("full return works and reconciles stock and money", async () => {
    const purchase = await seedReceivedPurchase(5, 100);
    const item = purchase.items[0];

    const pr = await createPurchaseReturn({
      purchaseId: purchase._id,
      items: [{ purchaseItemId: item._id, quantity: 5 }],
      performedBy: user._id,
    });

    expect(pr.grandTotal).toBe(purchase.grandTotal);
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(0);
    expect((await Party.findById(supplier._id)).payableBalance).toBe(0);
  });

  test("multiple partial returns (0.1 + 0.2 + 0.3) reconcile exact final return and reject over-return with 409", async () => {
    const purchase = await seedReceivedPurchase(0.6, 100);
    const item = purchase.items[0];

    const r1 = await createPurchaseReturn({
      purchaseId: purchase._id,
      items: [{ purchaseItemId: item._id, quantity: 0.1 }],
      performedBy: user._id,
    });
    const r2 = await createPurchaseReturn({
      purchaseId: purchase._id,
      items: [{ purchaseItemId: item._id, quantity: 0.2 }],
      performedBy: user._id,
    });
    const r3 = await createPurchaseReturn({
      purchaseId: purchase._id,
      items: [{ purchaseItemId: item._id, quantity: 0.3 }],
      performedBy: user._id,
    });

    expect(
      Math.round((r1.grandTotal + r2.grandTotal + r3.grandTotal) * 100) / 100,
    ).toBe(purchase.grandTotal);
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(0);

    await expect(
      createPurchaseReturn({
        purchaseId: purchase._id,
        items: [{ purchaseItemId: item._id, quantity: 0.01 }],
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    // Over-return before exhaustion also rejects with 409
    const p2 = await seedReceivedPurchase(1, 100);
    await expect(
      createPurchaseReturn({
        purchaseId: p2._id,
        items: [{ purchaseItemId: p2.items[0]._id, quantity: 1.01 }],
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  test.each([0.125, 0.001, 0.234567, 0.1234567])(
    "rejects arbitrary >2-decimal return quantity %p with 400",
    async (badQty) => {
      const purchase = await seedReceivedPurchase(5, 100);
      await expect(
        createPurchaseReturn({
          purchaseId: purchase._id,
          items: [{ purchaseItemId: purchase.items[0]._id, quantity: badQty }],
          performedBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });
    },
  );

  test("cancelPurchaseReturn restores stock and status cleanly", async () => {
    const purchase = await seedReceivedPurchase(4, 100);
    const pr = await createPurchaseReturn({
      purchaseId: purchase._id,
      items: [{ purchaseItemId: purchase.items[0]._id, quantity: 1.5 }],
      performedBy: user._id,
    });

    expect((await Stock.findOne({ product: product._id })).quantity).toBe(2.5);

    const cancelled = await cancelPurchaseReturn({
      returnId: pr._id,
      reason: "Cancelled by supplier",
      performedBy: user._id,
    });

    expect(cancelled.status).toBe("cancelled");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(4);
  });

  test("rejects sequential duplicate cancellation without restoring stock twice", async () => {
    const purchase = await seedReceivedPurchase(4, 100);

    const pr = await createPurchaseReturn({
      purchaseId: purchase._id,
      items: [{ purchaseItemId: purchase.items[0]._id, quantity: 1.5 }],
      performedBy: user._id,
    });

    await cancelPurchaseReturn({
      returnId: pr._id,
      reason: "First cancellation",
      performedBy: user._id,
    });

    await expect(
      cancelPurchaseReturn({
        returnId: pr._id,
        reason: "Duplicate cancellation",
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(
      await StockMovement.countDocuments({
        type: "purchase_return_cancel",
        referenceId: pr._id,
      }),
    ).toBe(1);

    expect((await Stock.findOne({ product: product._id })).quantity).toBe(4);
  });

  test("concurrent cancellation restores stock only once", async () => {
    const purchase = await seedReceivedPurchase(4, 100);

    const pr = await createPurchaseReturn({
      purchaseId: purchase._id,
      items: [{ purchaseItemId: purchase.items[0]._id, quantity: 1.5 }],
      performedBy: user._id,
    });

    const results = await Promise.allSettled([
      cancelPurchaseReturn({
        returnId: pr._id,
        reason: "Concurrent cancellation A",
        performedBy: user._id,
      }),
      cancelPurchaseReturn({
        returnId: pr._id,
        reason: "Concurrent cancellation B",
        performedBy: user._id,
      }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);

    expect(
      await StockMovement.countDocuments({
        type: "purchase_return_cancel",
        referenceId: pr._id,
      }),
    ).toBe(1);

    expect((await Stock.findOne({ product: product._id })).quantity).toBe(4);

    const finalReturn = await PurchaseReturn.findById(pr._id);
    expect(finalReturn.status).toBe("cancelled");
  });

  test("transaction rollback leaves no PurchaseReturn or StockMovement on failure", async () => {
    const purchase = await seedReceivedPurchase(2, 100);
    // Reduce stock below return quantity so createStockMovement fails mid-transaction
    await Stock.findOneAndUpdate({ product: product._id }, { quantity: 0.5 });

    await expect(
      createPurchaseReturn({
        purchaseId: purchase._id,
        items: [{ purchaseItemId: purchase.items[0]._id, quantity: 1 }],
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(await PurchaseReturn.countDocuments({})).toBe(0);
    expect(
      await StockMovement.countDocuments({ type: "purchase_return" }),
    ).toBe(0);
  });

  test("exact available payable balance and supplier credit succeed without underflow", async () => {
    const p1 = await seedReceivedPurchase(1, 100);
    const pr1 = await createPurchaseReturn({
      purchaseId: p1._id,
      items: [{ purchaseItemId: p1.items[0]._id, quantity: 1 }],
      performedBy: user._id,
    });

    expect(pr1.payableReduction).toBe(100);
    expect(pr1.supplierCredit).toBe(0);
    expect((await Party.findById(supplier._id)).payableBalance).toBe(0);

    const p2 = await seedReceivedPurchase(1, 100);
    await createPaymentVoucher({
      partyId: supplier._id,
      amount: 100,
      paymentMethod: "cash",
      allocationMode: "against_bill",
      allocations: [
        {
          documentType: "purchase",
          documentId: p2._id,
          allocatedAmount: 100,
        },
      ],
      createdBy: user._id,
    });

    const pr2 = await createPurchaseReturn({
      purchaseId: p2._id,
      items: [{ purchaseItemId: p2.items[0]._id, quantity: 1 }],
      performedBy: user._id,
    });

    expect(pr2.payableReduction).toBe(0);
    expect(pr2.supplierCredit).toBe(100);
    expect((await Party.findById(supplier._id)).receivableBalance).toBe(100);

    const cancelled = await cancelPurchaseReturn({
      returnId: pr2._id,
      reason: "Supplier credit reversal test",
      performedBy: user._id,
    });

    expect(cancelled.status).toBe("cancelled");
    expect((await Party.findById(supplier._id)).receivableBalance).toBe(0);
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(1);
  });

  test("payable balance short by ₹0.01 rejects purchase return with 409 and rolls back", async () => {
    const purchase = await seedReceivedPurchase(1, 100);
    await Party.findByIdAndUpdate(supplier._id, { payableBalance: 99.99 });

    await expect(
      createPurchaseReturn({
        purchaseId: purchase._id,
        items: [{ purchaseItemId: purchase.items[0]._id, quantity: 1 }],
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect((await Party.findById(supplier._id)).payableBalance).toBe(99.99);
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(1);
    expect(await PurchaseReturn.countDocuments({})).toBe(0);
    expect(
      await StockMovement.countDocuments({ type: "purchase_return" }),
    ).toBe(0);
  });

  test("insufficient supplier credit (short by ₹0.01) rejects cancellation with 409 and rolls back", async () => {
    const purchase = await seedReceivedPurchase(1, 100);
    await createPaymentVoucher({
      partyId: supplier._id,
      amount: 100,
      paymentMethod: "cash",
      allocationMode: "against_bill",
      allocations: [
        {
          documentType: "purchase",
          documentId: purchase._id,
          allocatedAmount: 100,
        },
      ],
      createdBy: user._id,
    });

    const pr = await createPurchaseReturn({
      purchaseId: purchase._id,
      items: [{ purchaseItemId: purchase.items[0]._id, quantity: 1 }],
      performedBy: user._id,
    });

    expect(pr.supplierCredit).toBe(100);
    await Party.findByIdAndUpdate(supplier._id, { receivableBalance: 99.99 });

    await expect(
      cancelPurchaseReturn({
        returnId: pr._id,
        reason: "Credit already partially consumed",
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect((await PurchaseReturn.findById(pr._id)).status).toBe("posted");
    expect((await Party.findById(supplier._id)).receivableBalance).toBe(99.99);
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(0);
    expect(
      await StockMovement.countDocuments({ type: "purchase_return_cancel" }),
    ).toBe(0);
  });

  test("blocks cancellation when a later Payment Voucher supplier advance exists", async () => {
    const purchase = await seedReceivedPurchase(1, 100);

    await createPaymentVoucher({
      partyId: supplier._id,
      amount: 100,
      paymentMethod: "cash",
      allocationMode: "against_bill",
      allocations: [
        {
          documentType: "purchase",
          documentId: purchase._id,
          allocatedAmount: 100,
        },
      ],
      createdBy: user._id,
    });

    const pr = await createPurchaseReturn({
      purchaseId: purchase._id,
      items: [{ purchaseItemId: purchase.items[0]._id, quantity: 1 }],
      performedBy: user._id,
    });

    expect(pr.supplierCredit).toBe(100);

    const advanceVoucher = await createPaymentVoucher({
      partyId: supplier._id,
      amount: 25,
      paymentMethod: "cash",
      allocationMode: "advance",
      allocations: [],
      createdBy: user._id,
    });

    // Ensure deterministic chronological ordering in this test.
    await Voucher.collection.updateOne(
      { _id: advanceVoucher._id },
      {
        $set: {
          createdAt: new Date(pr.createdAt.getTime() + 1000),
        },
      },
    );

    await expect(
      cancelPurchaseReturn({
        returnId: pr._id,
        reason: "Test later supplier advance",
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect((await PurchaseReturn.findById(pr._id)).status).toBe("posted");
    expect((await Party.findById(supplier._id)).receivableBalance).toBe(125);
    expect(
      await StockMovement.countDocuments({
        type: "purchase_return_cancel",
        referenceId: pr._id,
      }),
    ).toBe(0);
  });

  test("allows cancellation when an older supplier advance is adjusted later and sufficient credit remains", async () => {
    // 1. Create and settle the original purchase.
    const purchase = await seedReceivedPurchase(1, 100);

    await createPaymentVoucher({
      partyId: supplier._id,
      amount: 100,
      paymentMethod: "cash",
      allocationMode: "against_bill",
      allocations: [
        {
          documentType: "purchase",
          documentId: purchase._id,
          allocatedAmount: 100,
        },
      ],
      createdBy: user._id,
    });

    // 2. Create an advance voucher BEFORE the Purchase Return.
    const advanceVoucher = await createPaymentVoucher({
      partyId: supplier._id,
      amount: 25,
      paymentMethod: "cash",
      allocationMode: "advance",
      allocations: [],
      createdBy: user._id,
    });

    // 3. Create Purchase Return and generate ₹100 supplier credit.
    const pr = await createPurchaseReturn({
      purchaseId: purchase._id,
      items: [{ purchaseItemId: purchase.items[0]._id, quantity: 1 }],
      performedBy: user._id,
    });

    expect(pr.supplierCredit).toBe(100);

    // 4. Create another purchase to adjust the older advance against.
    const anotherPurchase = await seedReceivedPurchase(1, 50);

    // 5. Adjust the older advance AFTER the Purchase Return.
    await applyAdvanceAdjustment({
      voucherId: advanceVoucher._id,
      documentId: anotherPurchase._id,
      amount: 25,
      performedBy: user._id,
    });

    // The ₹25 older advance is used. The ₹100 Purchase Return credit remains.
    const supplierAfterAdjustment = await Party.findById(supplier._id);
    expect(supplierAfterAdjustment.receivableBalance).toBe(100);

    // 6. Cancellation should succeed because sufficient credit remains.
    const cancelledPR = await cancelPurchaseReturn({
      returnId: pr._id,
      reason: "Test cancellation after older advance adjustment",
      performedBy: user._id,
    });

    expect(cancelledPR.status).toBe("cancelled");

    const finalSupplier = await Party.findById(supplier._id);
    expect(finalSupplier.receivableBalance).toBe(0);
    expect(finalSupplier.payableBalance).toBe(25);

    expect(
      await StockMovement.countDocuments({
        type: "purchase_return_cancel",
        referenceId: pr._id,
      }),
    ).toBe(1);
  });

  test("blocks cancellation when a later Purchase Return generated supplier credit", async () => {
    const firstPurchase = await seedReceivedPurchase(1, 100);

    await createPaymentVoucher({
      partyId: supplier._id,
      amount: 100,
      paymentMethod: "cash",
      allocationMode: "against_bill",
      allocations: [
        {
          documentType: "purchase",
          documentId: firstPurchase._id,
          allocatedAmount: 100,
        },
      ],
      createdBy: user._id,
    });

    const firstReturn = await createPurchaseReturn({
      purchaseId: firstPurchase._id,
      items: [{ purchaseItemId: firstPurchase.items[0]._id, quantity: 1 }],
      performedBy: user._id,
    });

    expect(firstReturn.supplierCredit).toBe(100);

    const secondPurchase = await seedReceivedPurchase(1, 100);

    await createPaymentVoucher({
      partyId: supplier._id,
      amount: 100,
      paymentMethod: "cash",
      allocationMode: "against_bill",
      allocations: [
        {
          documentType: "purchase",
          documentId: secondPurchase._id,
          allocatedAmount: 100,
        },
      ],
      createdBy: user._id,
    });

    const secondReturn = await createPurchaseReturn({
      purchaseId: secondPurchase._id,
      items: [{ purchaseItemId: secondPurchase.items[0]._id, quantity: 1 }],
      performedBy: user._id,
    });

    expect(secondReturn.supplierCredit).toBe(100);

    // Ensure deterministic chronological ordering.
    await PurchaseReturn.collection.updateOne(
      { _id: secondReturn._id },
      {
        $set: {
          createdAt: new Date(firstReturn.createdAt.getTime() + 1000),
        },
      },
    );

    await expect(
      cancelPurchaseReturn({
        returnId: firstReturn._id,
        reason: "Test later Purchase Return credit",
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect((await PurchaseReturn.findById(firstReturn._id)).status).toBe(
      "posted",
    );

    expect((await Party.findById(supplier._id)).receivableBalance).toBe(200);
  });

  test("rejects cancellation when original purchase return stock movement is missing", async () => {
    const purchase = await seedReceivedPurchase(4, 100);

    const pr = await createPurchaseReturn({
      purchaseId: purchase._id,
      items: [{ purchaseItemId: purchase.items[0]._id, quantity: 1.5 }],
      performedBy: user._id,
    });

    await StockMovement.deleteOne({
      type: "purchase_return",
      referenceId: pr._id,
    });

    await expect(
      cancelPurchaseReturn({
        returnId: pr._id,
        reason: "Test missing original movement",
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect((await PurchaseReturn.findById(pr._id)).status).toBe("posted");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(2.5);

    expect(
      await StockMovement.countDocuments({
        type: "purchase_return_cancel",
        referenceId: pr._id,
      }),
    ).toBe(0);
  });

  test("rejects cancellation when original stock movement quantity does not match return quantity", async () => {
    const purchase = await seedReceivedPurchase(4, 100);

    const pr = await createPurchaseReturn({
      purchaseId: purchase._id,
      items: [{ purchaseItemId: purchase.items[0]._id, quantity: 1.5 }],
      performedBy: user._id,
    });

    const originalMovement = await StockMovement.findOne({
      type: "purchase_return",
      referenceId: pr._id,
    });

    expect(originalMovement).not.toBeNull();

    await StockMovement.collection.updateOne(
      { _id: originalMovement._id },
      {
        $set: {
          quantity: originalMovement.quantity + 1,
        },
      },
    );

    await expect(
      cancelPurchaseReturn({
        returnId: pr._id,
        reason: "Test incorrect original movement quantity",
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect((await PurchaseReturn.findById(pr._id)).status).toBe("posted");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(2.5);

    expect(
      await StockMovement.countDocuments({
        type: "purchase_return_cancel",
        referenceId: pr._id,
      }),
    ).toBe(0);
  });

  test("legacy >2-decimal remainder is rejected with 400", async () => {
    const purchase = await seedReceivedPurchase(1, 100);
    await Purchase.collection.updateOne(
      { _id: purchase._id },
      { $set: { "items.0.quantity": 1.234 } },
    );
    await Stock.collection.updateOne(
      { product: product._id },
      { $set: { quantity: 1.234 } },
    );

    await expect(
      createPurchaseReturn({
        purchaseId: purchase._id,
        items: [{ purchaseItemId: purchase.items[0]._id, quantity: 1.234 }],
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(await PurchaseReturn.countDocuments({})).toBe(0);
    expect(
      await StockMovement.countDocuments({ type: "purchase_return" }),
    ).toBe(0);
  });
});
