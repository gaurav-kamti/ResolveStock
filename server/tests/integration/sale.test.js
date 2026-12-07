const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const User = require("../../src/modules/auth/models/user.model");
const Category = require("../../src/modules/categories/models/category.model");
const Unit = require("../../src/modules/units/models/unit.model");
const Party = require("../../src/modules/parties/models/party.model");
const Product = require("../../src/modules/products/models/product.model");
const BusinessSettings = require("../../src/modules/settings/models/businessSettings.model");
const Stock = require("../../src/modules/inventory/models/stock.model");
const StockMovement = require("../../src/modules/inventory/models/stockMovement.model");
const Sale = require("../../src/modules/sales/models/sale.model");

const {
  createStockMovement,
} = require("../../src/modules/inventory/inventory.service");
const {
  createSale,
  completeSale,
  cancelSale,
} = require("../../src/modules/sales/sale.service");

describe("Sales service integration tests (Phase 6)", () => {
  let replSet;
  let user;
  let customer;
  let product;
  let unit;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    await mongoose.connect(replSet.getUri());

    await BusinessSettings.create({
      businessName: "Test Business",
      gstRegistrationType: "unregistered",
    });

    user = await User.create({
      name: "Sale Admin",
      email: "sale-test@resolvestock.test",
      password: "hashed-password",
      role: "admin",
    });
    const category = await Category.create({ name: "Sale Cat" });
    unit = await Unit.create({ name: "Kilogram", symbol: "kg" });
    customer = await Party.create({
      name: "Sale Cust",
      type: "customer",
      receivableBalance: 0,
    });
    product = await Product.create({
      name: "Sugar",
      sku: "SUGAR-1",
      category: category._id,
      unit: unit._id,
      purchasePrice: 40,
      sellingPrice: 50,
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
      Sale.deleteMany({}),
    ]);
    await Party.findByIdAndUpdate(customer._id, { receivableBalance: 0 });
  });

  test("rejects >2-decimal direct service call in createSale", async () => {
    await expect(
      createSale({
        customerId: customer._id,
        items: [{ product: product._id, quantity: 0.125 }],
        createdBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(await Sale.countDocuments({})).toBe(0);
  });

  test("creates, completes, and cancels multi-line same-product fractional sale (0.1 + 0.2)", async () => {
    await createStockMovement({
      productId: product._id,
      type: "opening",
      quantity: 1.0,
      unitCost: 40,
      performedBy: user._id,
    });

    const draft = await createSale({
      customerId: customer._id,
      items: [
        { product: product._id, quantity: 0.1, unitPrice: 50 },
        { product: product._id, quantity: 0.2, unitPrice: 50 },
      ],
      createdBy: user._id,
    });

    expect(draft.subtotal).toBe(15);
    expect(draft.grandTotal).toBe(15);

    const completed = await completeSale({
      saleId: draft._id,
      performedBy: user._id,
    });
    expect(completed.status).toBe("completed");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(0.7);

    const cancelled = await cancelSale({
      saleId: completed._id,
      reason: "Test cancel",
      cancelledBy: user._id,
    });
    expect(cancelled.status).toBe("cancelled");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(1);
    expect((await Party.findById(customer._id)).receivableBalance).toBe(0);
  });

  test("cancelSale restores exact historical 6-decimal quantities", async () => {
    const saleId = new mongoose.Types.ObjectId();
    await Sale.collection.insertOne({
      _id: saleId,
      invoiceNumber: "INV-HIST-1",
      customer: customer._id,
      customerName: customer.name,
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          product: product._id,
          productName: product.name,
          sku: product.sku,
          unit: unit._id,
          unitName: unit.name,
          unitSymbol: unit.symbol,
          quantity: 1.234567,
          unitPrice: 100,
          discountAmount: 0,
          gstRate: 0,
          cgstRate: 0,
          sgstRate: 0,
          igstRate: 0,
          taxableAmount: 123.46,
          cgstAmount: 0,
          sgstAmount: 0,
          igstAmount: 0,
          taxAmount: 0,
          totalAmount: 123.46,
        },
      ],
      subtotal: 123.46,
      discountTotal: 0,
      taxableAmount: 123.46,
      totalCGST: 0,
      totalSGST: 0,
      totalIGST: 0,
      taxTotal: 0,
      grandTotal: 123.46,
      status: "completed",
      completedAt: new Date(),
      createdBy: user._id,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await Stock.create({ product: product._id, quantity: 0, averageCost: 40 });
    await Party.findByIdAndUpdate(customer._id, { receivableBalance: 123.46 });
    await StockMovement.collection.insertOne({
      product: product._id,
      type: "sale",
      direction: "out",
      quantity: 1.234567,
      unitCost: 40,
      referenceType: "sale",
      referenceId: saleId,
      performedBy: user._id,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const cancelled = await cancelSale({
      saleId,
      reason: "Legacy cancel",
      cancelledBy: user._id,
    });

    expect(cancelled.status).toBe("cancelled");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(
      1.234567,
    );
  });
});
