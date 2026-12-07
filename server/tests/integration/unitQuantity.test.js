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
const SalesReturn = require("../../src/modules/salesReturns/models/salesReturn.model");
const Purchase = require("../../src/modules/purchases/models/purchase.model");
const PurchaseReturn = require("../../src/modules/purchaseReturns/models/purchaseReturn.model");

const {
  createUnitSchema,
  updateUnitSchema,
} = require("../../src/modules/units/unit.validation");
const {
  createUnit,
  updateUnit,
} = require("../../src/modules/units/unit.controller");
const {
  createProduct,
  updateProduct,
} = require("../../src/modules/products/product.controller");
const {
  createStockMovement,
} = require("../../src/modules/inventory/inventory.service");
const {
  createSale,
  completeSale,
  cancelSale,
} = require("../../src/modules/sales/sale.service");
const {
  createPurchase,
  receivePurchase,
} = require("../../src/modules/purchases/purchase.service");
const {
  createSalesReturn,
} = require("../../src/modules/salesReturns/salesReturn.service");
const {
  createPurchaseReturn,
} = require("../../src/modules/purchaseReturns/purchaseReturn.service");

const runController = (fn, validated) =>
  new Promise((resolve, reject) => {
    const req = { validated };
    const res = {
      status(code) {
        return {
          json(payload) {
            resolve({ statusCode: code, body: payload });
          },
        };
      },
    };
    fn(req, res, (err) => {
      if (err) reject(err);
    });
  });

describe("Unit-aware quantity validation integration tests", () => {
  let replSet;
  let user;
  let category;
  let pcsUnit;
  let kgUnit;
  let customer;
  let supplier;
  let pcsProduct;
  let kgProduct;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    await mongoose.connect(replSet.getUri());

    await BusinessSettings.create({
      businessName: "Unit Test Co",
      gstRegistrationType: "unregistered",
    });

    user = await User.create({
      name: "Unit Admin",
      email: "unit-admin@resolvestock.test",
      password: "hashed-password",
      role: "admin",
    });
    category = await Category.create({ name: "General" });
    pcsUnit = await Unit.create({ name: "Piece", symbol: "pcs" });
    kgUnit = await Unit.create({ name: "Kilogram", symbol: "kg" });

    customer = await Party.create({ name: "Unit Cust", type: "customer" });
    supplier = await Party.create({ name: "Unit Supp", type: "supplier" });

    pcsProduct = await Product.create({
      name: "Phone",
      sku: "PHONE-1",
      category: category._id,
      unit: pcsUnit._id,
      purchasePrice: 500,
      sellingPrice: 700,
      minimumStockLevel: 2,
    });
    kgProduct = await Product.create({
      name: "Sugar",
      sku: "SUGAR-KG",
      category: category._id,
      unit: kgUnit._id,
      purchasePrice: 40,
      sellingPrice: 50,
      minimumStockLevel: 1.5,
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
      SalesReturn.deleteMany({}),
      Purchase.deleteMany({}),
      PurchaseReturn.deleteMany({}),
    ]);
    await Party.findByIdAndUpdate(customer._id, {
      receivableBalance: 0,
      payableBalance: 0,
    });
    await Party.findByIdAndUpdate(supplier._id, {
      receivableBalance: 0,
      payableBalance: 0,
    });
  });

  test("Unit model and Zod schema default pcs to maxDecimals=0 and others to maxDecimals=2", async () => {
    expect(pcsUnit.maxDecimals).toBe(0);
    expect(kgUnit.maxDecimals).toBe(2);

    expect(
      createUnitSchema.safeParse({
        body: { name: "Box", symbol: "box", maxDecimals: 0 },
        params: {},
        query: {},
      }).success,
    ).toBe(true);
    expect(
      createUnitSchema.safeParse({
        body: { name: "Bad", symbol: "bad", maxDecimals: 3 },
        params: {},
        query: {},
      }).success,
    ).toBe(false);
    expect(
      updateUnitSchema.safeParse({
        body: { maxDecimals: 2 },
        params: { id: pcsUnit._id.toString() },
        query: {},
      }).success,
    ).toBe(true);

    const created = await runController(createUnit, {
      body: { name: "Litre", symbol: "L" },
    });
    expect(created.statusCode).toBe(201);
    expect(created.body.data.unit.maxDecimals).toBe(2);
  });

  test("Product minimumStockLevel enforces whole numbers for pcs and 2 decimals for kg", async () => {
    await expect(
      runController(createProduct, {
        body: {
          name: "Bad Pcs Prod",
          sku: "BAD-PCS-1",
          category: category._id.toString(),
          unit: pcsUnit._id.toString(),
          purchasePrice: 10,
          sellingPrice: 20,
          minimumStockLevel: 1.5,
        },
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const goodKg = await runController(createProduct, {
      body: {
        name: "Good Kg Prod",
        sku: "GOOD-KG-1",
        category: category._id.toString(),
        unit: kgUnit._id.toString(),
        purchasePrice: 10,
        sellingPrice: 20,
        minimumStockLevel: 1.25,
      },
    });
    expect(goodKg.statusCode).toBe(201);

    await expect(
      runController(updateProduct, {
        params: { id: pcsProduct._id.toString() },
        body: { minimumStockLevel: 1.5 },
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  test("Inventory, Sales, Purchases, Sales Returns, and Purchase Returns enforce 1 pcs accepted, 1.5 pcs rejected, 1.25 kg accepted, 1.234 kg rejected", async () => {
    // Inventory opening & adjustments
    await expect(
      createStockMovement({
        productId: pcsProduct._id,
        type: "opening",
        quantity: 1.5,
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    await createStockMovement({
      productId: pcsProduct._id,
      type: "opening",
      quantity: 10,
      performedBy: user._id,
    });
    await createStockMovement({
      productId: pcsProduct._id,
      type: "adjustment_in",
      quantity: 1,
      performedBy: user._id,
    });

    await expect(
      createStockMovement({
        productId: kgProduct._id,
        type: "opening",
        quantity: 1.234,
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    await createStockMovement({
      productId: kgProduct._id,
      type: "opening",
      quantity: 1.25,
      performedBy: user._id,
    });

    // Sales
    await expect(
      createSale({
        customerId: customer._id,
        items: [{ product: pcsProduct._id, quantity: 1.5 }],
        createdBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    await expect(
      createSale({
        customerId: customer._id,
        items: [{ product: kgProduct._id, quantity: 1.234 }],
        createdBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const saleDraft = await createSale({
      customerId: customer._id,
      items: [
        { product: pcsProduct._id, quantity: 1 },
        { product: kgProduct._id, quantity: 1.25 },
      ],
      createdBy: user._id,
    });
    const saleDone = await completeSale({
      saleId: saleDraft._id,
      performedBy: user._id,
    });

    // Sales Return
    await expect(
      createSalesReturn({
        saleId: saleDone._id,
        items: [{ saleItemId: saleDone.items[0]._id, quantity: 0.5 }],
        createdBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const sr = await createSalesReturn({
      saleId: saleDone._id,
      items: [
        { saleItemId: saleDone.items[0]._id, quantity: 1 },
        { saleItemId: saleDone.items[1]._id, quantity: 1.25 },
      ],
      createdBy: user._id,
    });
    expect(sr.items[0].quantity).toBe(1);
    expect(sr.items[1].quantity).toBe(1.25);

    // Purchases
    await expect(
      createPurchase({
        supplierId: supplier._id,
        taxType: "not_applicable",
        items: [{ product: pcsProduct._id, quantity: 1.5, unitPrice: 500 }],
        createdBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    await expect(
      createPurchase({
        supplierId: supplier._id,
        taxType: "not_applicable",
        items: [{ product: kgProduct._id, quantity: 1.234, unitPrice: 40 }],
        createdBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const purDraft = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [
        { product: pcsProduct._id, quantity: 2, unitPrice: 500 },
        { product: kgProduct._id, quantity: 1.25, unitPrice: 40 },
      ],
      createdBy: user._id,
    });
    const purDone = await receivePurchase({
      purchaseId: purDraft._id,
      performedBy: user._id,
    });

    // Purchase Return
    await expect(
      createPurchaseReturn({
        purchaseId: purDone._id,
        items: [{ purchaseItemId: purDone.items[0]._id, quantity: 1.5 }],
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const pr = await createPurchaseReturn({
      purchaseId: purDone._id,
      items: [
        { purchaseItemId: purDone.items[0]._id, quantity: 1 },
        { purchaseItemId: purDone.items[1]._id, quantity: 1.25 },
      ],
      performedBy: user._id,
    });
    expect(pr.items[0].quantity).toBe(1);
    expect(pr.items[1].quantity).toBe(1.25);
  });

  test("prevents changing Unit.maxDecimals to 0 or Product.unit to pcs when fractional stock/minimumStockLevel exists", async () => {
    await createStockMovement({
      productId: kgProduct._id,
      type: "opening",
      quantity: 1.25,
      performedBy: user._id,
    });

    await expect(
      runController(updateUnit, {
        params: { id: kgUnit._id.toString() },
        body: { maxDecimals: 0 },
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    await expect(
      runController(updateProduct, {
        params: { id: kgProduct._id.toString() },
        body: { unit: pcsUnit._id.toString(), minimumStockLevel: 1 },
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  test("internal cancelSale on historical 6-decimal pcs sale still restores exact 1.234567", async () => {
    const saleId = new mongoose.Types.ObjectId();
    await Sale.collection.insertOne({
      _id: saleId,
      invoiceNumber: "INV-PCS-HIST",
      customer: customer._id,
      customerName: customer.name,
      items: [
        {
          _id: new mongoose.Types.ObjectId(),
          product: pcsProduct._id,
          productName: pcsProduct.name,
          sku: pcsProduct.sku,
          unit: pcsUnit._id,
          unitName: pcsUnit.name,
          unitSymbol: pcsUnit.symbol,
          quantity: 1.234567,
          unitPrice: 100,
          taxableAmount: 123.46,
          taxAmount: 0,
          totalAmount: 123.46,
        },
      ],
      subtotal: 123.46,
      taxableAmount: 123.46,
      grandTotal: 123.46,
      status: "completed",
      completedAt: new Date(),
      createdBy: user._id,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await Stock.create({ product: pcsProduct._id, quantity: 0, averageCost: 500 });
    await Party.findByIdAndUpdate(customer._id, { receivableBalance: 123.46 });
    await StockMovement.collection.insertOne({
      product: pcsProduct._id,
      type: "sale",
      direction: "out",
      quantity: 1.234567,
      unitCost: 500,
      referenceType: "sale",
      referenceId: saleId,
      performedBy: user._id,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const cancelled = await cancelSale({
      saleId,
      reason: "Historical cancel",
      cancelledBy: user._id,
    });
    expect(cancelled.status).toBe("cancelled");
    expect((await Stock.findOne({ product: pcsProduct._id })).quantity).toBe(
      1.234567,
    );
  });
});
