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

const {
  createPurchase,
  receivePurchase,
} = require("../../src/modules/purchases/purchase.service");
const {
  createPurchaseReturn,
  cancelPurchaseReturn,
} = require("../../src/modules/purchaseReturns/purchaseReturn.service");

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
});
