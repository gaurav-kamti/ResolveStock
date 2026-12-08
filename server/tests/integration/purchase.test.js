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

const {
  createPurchase,
  receivePurchase,
  cancelPurchase,
} = require("../../src/modules/purchases/purchase.service");

describe("Purchase service integration tests (Phase 6)", () => {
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
      name: "Pur Admin",
      email: "pur-test@resolvestock.test",
      password: "hashed-password",
      role: "admin",
    });
    const category = await Category.create({ name: "Pur Cat" });
    const unit = await Unit.create({ name: "Kilogram", symbol: "kg" });
    supplier = await Party.create({
      name: "Pur Supp",
      type: "supplier",
      payableBalance: 0,
    });
    product = await Product.create({
      name: "Flour",
      sku: "FLOUR-1",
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
    ]);
    await Party.findByIdAndUpdate(supplier._id, { payableBalance: 0 });
  });

  test("rejects >2-decimal direct service call in createPurchase", async () => {
    await expect(
      createPurchase({
        supplierId: supplier._id,
        taxType: "not_applicable",
        items: [{ product: product._id, quantity: 0.125, unitPrice: 50 }],
        createdBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(await Purchase.countDocuments({})).toBe(0);
  });

  test("receives fractional purchase, preserves weighted-average cost, and cancels cleanly", async () => {
    const p1 = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 1.5, unitPrice: 40 }],
      createdBy: user._id,
    });
    await receivePurchase({ purchaseId: p1._id, performedBy: user._id });

    const p2 = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 0.5, unitPrice: 80 }],
      createdBy: user._id,
    });
    await receivePurchase({ purchaseId: p2._id, performedBy: user._id });

    const stockAfterReceive = await Stock.findOne({ product: product._id });
    expect(stockAfterReceive.quantity).toBe(2);
    // (1.5 * 40 + 0.5 * 80) / 2 = 100 / 2 = 50
    expect(stockAfterReceive.averageCost).toBe(50);

    const cancelled = await cancelPurchase({
      purchaseId: p2._id,
      reason: "Wrong batch",
      performedBy: user._id,
    });
    expect(cancelled.status).toBe("cancelled");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(1.5);
  });

  test("transaction rollback leaves no StockMovement when receivePurchase fails", async () => {
    const p = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 2.25, unitPrice: 40 }],
      createdBy: user._id,
    });

    // Deactivate supplier so receivePurchase fails after or before movement
    await Party.findByIdAndUpdate(supplier._id, { isActive: false });
    await expect(
      receivePurchase({ purchaseId: p._id, performedBy: user._id }),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(await StockMovement.countDocuments({})).toBe(0);
    await Party.findByIdAndUpdate(supplier._id, { isActive: true });
  });

  test("cancels multi-line same-product fractional purchase (0.1 + 0.2) accurately", async () => {
    const p = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [
        { product: product._id, quantity: 0.1, unitPrice: 40 },
        { product: product._id, quantity: 0.2, unitPrice: 70 },
      ],
      createdBy: user._id,
    });
    await receivePurchase({ purchaseId: p._id, performedBy: user._id });

    const stockBefore = await Stock.findOne({ product: product._id });
    expect(stockBefore.quantity).toBe(0.3);

    const cancelled = await cancelPurchase({
      purchaseId: p._id,
      reason: "Multi-line fractional cancel",
      performedBy: user._id,
    });

    expect(cancelled.status).toBe("cancelled");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(0);
    expect((await Party.findById(supplier._id)).payableBalance).toBe(0);
  });
});
