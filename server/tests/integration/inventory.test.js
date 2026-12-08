const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const User = require("../../src/modules/auth/models/user.model");
const Category = require("../../src/modules/categories/models/category.model");
const Unit = require("../../src/modules/units/models/unit.model");
const Product = require("../../src/modules/products/models/product.model");
const Stock = require("../../src/modules/inventory/models/stock.model");
const StockMovement = require("../../src/modules/inventory/models/stockMovement.model");

const {
  createStockMovement,
} = require("../../src/modules/inventory/inventory.service");

describe("Inventory service integration tests (Phase 6)", () => {
  let replSet;
  let user;
  let product;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    await mongoose.connect(replSet.getUri());

    user = await User.create({
      name: "Inv Admin",
      email: "inv-test@resolvestock.test",
      password: "hashed-password",
      role: "admin",
    });
    const category = await Category.create({ name: "Inv Cat" });
    const unit = await Unit.create({ name: "Litre", symbol: "L" });
    product = await Product.create({
      name: "Inv Oil",
      sku: "INV-OIL-1",
      category: category._id,
      unit: unit._id,
      purchasePrice: 100,
      sellingPrice: 120,
    });
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
    if (replSet) await replSet.stop();
  });

  beforeEach(async () => {
    await Promise.all([Stock.deleteMany({}), StockMovement.deleteMany({})]);
  });

  test("0.1 + 0.2 produces exact 0.3 stock balance and reconciles with movements", async () => {
    await createStockMovement({
      productId: product._id,
      type: "opening",
      quantity: 0.1,
      unitCost: 100,
      performedBy: user._id,
    });

    const { stock } = await createStockMovement({
      productId: product._id,
      type: "adjustment_in",
      quantity: 0.2,
      unitCost: 100,
      performedBy: user._id,
    });

    expect(stock.quantity).toBe(0.3);

    const movements = await StockMovement.find({ product: product._id });
    expect(movements).toHaveLength(2);
    const net = movements.reduce(
      (sum, m) => sum + (m.direction === "in" ? m.quantity : -m.quantity),
      0,
    );
    expect(Math.round(net * 1e6) / 1e6).toBe(stock.quantity);
  });

  test("0.7 - 0.6 allows subsequent stock-out of 0.1 without false insufficient-stock error", async () => {
    await createStockMovement({
      productId: product._id,
      type: "opening",
      quantity: 0.7,
      unitCost: 100,
      performedBy: user._id,
    });

    const afterFirstOut = await createStockMovement({
      productId: product._id,
      type: "adjustment_out",
      quantity: 0.6,
      performedBy: user._id,
    });
    expect(afterFirstOut.stock.quantity).toBe(0.1);

    const afterSecondOut = await createStockMovement({
      productId: product._id,
      type: "sale",
      quantity: 0.1,
      performedBy: user._id,
    });
    expect(afterSecondOut.stock.quantity).toBe(0);

    await expect(
      createStockMovement({
        productId: product._id,
        type: "adjustment_out",
        quantity: 0.01,
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  test("preserves 6-decimal legacy stock balance after 2-decimal movement and internal reversal", async () => {
    await Stock.create({
      product: product._id,
      quantity: 1.234567,
      averageCost: 100,
    });

    const afterSale = await createStockMovement({
      productId: product._id,
      type: "sale",
      quantity: 0.2,
      performedBy: user._id,
    });
    expect(afterSale.stock.quantity).toBe(1.034567);

    const afterReversal = await createStockMovement({
      productId: product._id,
      type: "sales_cancel",
      quantity: 1.234567,
      unitCost: 100,
      performedBy: user._id,
    });
    expect(afterReversal.stock.quantity).toBe(2.269134);
  });

  test("rejects >2-decimal user-originated movements at service level", async () => {
    for (const type of ["opening", "adjustment_in", "adjustment_out", "sale", "purchase"]) {
      await expect(
        createStockMovement({
          productId: product._id,
          type,
          quantity: 0.125,
          performedBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(await StockMovement.countDocuments({})).toBe(0);
    expect(await Stock.countDocuments({})).toBe(0);
  });

  test("clamps negligible IEEE-754 negative remainingValue on purchase_cancel (0.3 @ 0.01 + 1 @ 0)", async () => {
    await createStockMovement({
      productId: product._id,
      type: "purchase",
      quantity: 0.3,
      unitCost: 0.01,
      performedBy: user._id,
    });
    await createStockMovement({
      productId: product._id,
      type: "purchase",
      quantity: 1,
      unitCost: 0,
      performedBy: user._id,
    });

    const { stock } = await createStockMovement({
      productId: product._id,
      type: "purchase_cancel",
      quantity: 0.3,
      unitCost: 0.01,
      performedBy: user._id,
    });

    expect(stock.quantity).toBe(1);
    expect(stock.averageCost).toBe(0);
  });

  test("rejects materially negative remainingValue on purchase_cancel with 409", async () => {
    await Stock.create({
      product: product._id,
      quantity: 2,
      averageCost: 10,
    });

    await expect(
      createStockMovement({
        productId: product._id,
        type: "purchase_cancel",
        quantity: 1,
        unitCost: 25,
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});
