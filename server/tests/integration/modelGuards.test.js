const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const User = require("../../src/modules/auth/models/user.model");
const Category = require("../../src/modules/categories/models/category.model");
const Unit = require("../../src/modules/units/models/unit.model");
const Party = require("../../src/modules/parties/models/party.model");
const Product = require("../../src/modules/products/models/product.model");
const Stock = require("../../src/modules/inventory/models/stock.model");
const StockMovement = require("../../src/modules/inventory/models/stockMovement.model");
const Sale = require("../../src/modules/sales/models/sale.model");
const SalesReturn = require("../../src/modules/salesReturns/models/salesReturn.model");
const Purchase = require("../../src/modules/purchases/models/purchase.model");
const PurchaseReturn = require("../../src/modules/purchaseReturns/models/purchaseReturn.model");

describe("Mongoose model quantity validators (Phase 5)", () => {
  let replSet;
  let user;
  let category;
  let unit;
  let customer;
  let supplier;
  let product;
  let seq = 1;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    await mongoose.connect(replSet.getUri());

    user = await User.create({
      name: "Model Test Admin",
      email: "model-test@resolvestock.test",
      password: "hashed-password",
      role: "admin",
    });
    category = await Category.create({ name: "Model Category" });
    unit = await Unit.create({ name: "Kilogram", symbol: "kg" });
    customer = await Party.create({ name: "Cust", type: "customer" });
    supplier = await Party.create({ name: "Supp", type: "supplier" });
    product = await Product.create({
      name: "Rice",
      sku: "RICE-001",
      category: category._id,
      unit: unit._id,
      purchasePrice: 40,
      sellingPrice: 60,
      minimumStockLevel: 5,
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
  });

  const makeSalePayload = (quantity) => ({
    invoiceNumber: `INV-M-${seq++}`,
    customer: customer._id,
    customerName: customer.name,
    items: [
      {
        product: product._id,
        productName: product.name,
        sku: product.sku,
        unit: unit._id,
        unitName: unit.name,
        unitSymbol: unit.symbol,
        quantity,
        unitPrice: 60,
        taxableAmount: 60,
        taxAmount: 0,
        totalAmount: 60,
      },
    ],
    subtotal: 60,
    taxableAmount: 60,
    grandTotal: 60,
    status: "completed",
    createdBy: user._id,
  });

  const makePurchasePayload = (quantity) => ({
    purchaseNumber: `PUR-M-${seq++}`,
    supplier: supplier._id,
    supplierName: supplier.name,
    items: [
      {
        product: product._id,
        productName: product.name,
        sku: product.sku,
        unit: unit._id,
        unitName: unit.name,
        unitSymbol: unit.symbol,
        quantity,
        unitPrice: 40,
        taxableAmount: 40,
        taxAmount: 0,
        totalAmount: 40,
      },
    ],
    subtotal: 40,
    taxableAmount: 40,
    grandTotal: 40,
    createdBy: user._id,
  });

  describe("New document creation", () => {
    test("Product enforces <= 2 decimals on minimumStockLevel (allowing 0)", async () => {
      const p0 = await Product.create({
        name: "Zero Min",
        sku: `SKU-Z-${seq++}`,
        category: category._id,
        unit: unit._id,
        purchasePrice: 10,
        sellingPrice: 20,
        minimumStockLevel: 0,
      });
      expect(p0.minimumStockLevel).toBe(0);

      await expect(
        Product.create({
          name: "Bad Min",
          sku: `SKU-B-${seq++}`,
          category: category._id,
          unit: unit._id,
          purchasePrice: 10,
          sellingPrice: 20,
          minimumStockLevel: 1.125,
        }),
      ).rejects.toThrow(/2 decimal places/i);
    });

    test("Sale, Purchase, and PurchaseReturn enforce <= 2 decimals on new writes", async () => {
      const s = await Sale.create(makeSalePayload(1.25));
      expect(s.items[0].quantity).toBe(1.25);
      await expect(Sale.create(makeSalePayload(0.125))).rejects.toThrow(
        /2 decimal places/i,
      );

      const p = await Purchase.create(makePurchasePayload(2.5));
      expect(p.items[0].quantity).toBe(2.5);
      await expect(Purchase.create(makePurchasePayload(1.005))).rejects.toThrow(
        /2 decimal places/i,
      );

      await expect(
        PurchaseReturn.create({
          returnNumber: `PR-M-${seq++}`,
          purchase: p._id,
          purchaseNumber: p.purchaseNumber,
          supplier: supplier._id,
          supplierName: supplier.name,
          items: [
            {
              purchaseItemId: p.items[0]._id,
              product: product._id,
              productName: product.name,
              sku: product.sku,
              unit: unit._id,
              unitName: unit.name,
              unitSymbol: unit.symbol,
              quantity: 0.125,
              unitPrice: 40,
              taxableAmount: 5,
              taxAmount: 0,
              totalAmount: 5,
              stockUnitCost: 40,
            },
          ],
          subtotal: 5,
          taxableAmount: 5,
          grandTotal: 5,
          payableReduction: 5,
          supplierCredit: 0,
          createdBy: user._id,
        }),
      ).rejects.toThrow(/2 decimal places/i);
    });

    test("SalesReturn and Stock allow 6-decimal internal precision and reject > 6 decimals", async () => {
      const s = await Sale.create(makeSalePayload(2));
      const sr = await SalesReturn.create({
        returnNumber: `SR-M-${seq++}`,
        sale: s._id,
        invoiceNumber: s.invoiceNumber,
        customer: customer._id,
        customerName: customer.name,
        items: [
          {
            saleItemId: s.items[0]._id,
            product: product._id,
            productName: product.name,
            sku: product.sku,
            unit: unit._id,
            unitName: unit.name,
            unitSymbol: unit.symbol,
            quantity: 0.234567,
            unitPrice: 60,
            subtotal: 14.07,
            taxableAmount: 14.07,
            taxAmount: 0,
            totalAmount: 14.07,
            stockUnitCost: 40,
          },
        ],
        subtotal: 14.07,
        taxableAmount: 14.07,
        grandTotal: 14.07,
        receivableReduction: 14.07,
        customerCredit: 0,
        createdBy: user._id,
      });
      expect(sr.items[0].quantity).toBe(0.234567);

      await expect(
        SalesReturn.create({
          returnNumber: `SR-M-${seq++}`,
          sale: s._id,
          invoiceNumber: s.invoiceNumber,
          customer: customer._id,
          customerName: customer.name,
          items: [
            {
              saleItemId: s.items[0]._id,
              product: product._id,
              productName: product.name,
              sku: product.sku,
              unit: unit._id,
              unitName: unit.name,
              unitSymbol: unit.symbol,
              quantity: 0.1234567,
              unitPrice: 60,
              subtotal: 7.41,
              taxableAmount: 7.41,
              taxAmount: 0,
              totalAmount: 7.41,
              stockUnitCost: 40,
            },
          ],
          subtotal: 7.41,
          taxableAmount: 7.41,
          grandTotal: 7.41,
          receivableReduction: 7.41,
          customerCredit: 0,
          createdBy: user._id,
        }),
      ).rejects.toThrow(/6 decimal places/i);

      const st = await Stock.create({
        product: product._id,
        quantity: 1.234567,
        averageCost: 40,
      });
      expect(st.quantity).toBe(1.234567);

      await Stock.deleteMany({});
      await expect(
        Stock.create({ product: product._id, quantity: 0.1234567, averageCost: 40 }),
      ).rejects.toThrow(/6 decimal places/i);
    });

    test("StockMovement enforces 2 decimals for user types and 6 decimals for internal types", async () => {
      // User-originated: opening / adjustment_in / sale / purchase
      await expect(
        StockMovement.create({
          product: product._id,
          type: "opening",
          direction: "in",
          quantity: 0.125,
          performedBy: user._id,
        }),
      ).rejects.toThrow(/decimal precision/i);

      const validOpening = await StockMovement.create({
        product: product._id,
        type: "opening",
        direction: "in",
        quantity: 10.25,
        performedBy: user._id,
      });
      expect(validOpening.quantity).toBe(10.25);

      // Internal reversal: sales_cancel / sales_return_cancel
      const validReversal = await StockMovement.create({
        product: product._id,
        type: "sales_cancel",
        direction: "in",
        quantity: 1.234567,
        performedBy: user._id,
      });
      expect(validReversal.quantity).toBe(1.234567);

      await expect(
        StockMovement.create({
          product: product._id,
          type: "sales_return_cancel",
          direction: "out",
          quantity: 0.1234567,
          performedBy: user._id,
        }),
      ).rejects.toThrow(/decimal precision/i);
    });
  });

  describe("Historical 6-decimal documents & query updates", () => {
    test("legacy 6-decimal Sale remains readable and supports status-only findOneAndUpdate", async () => {
      // Insert directly to simulate historical 6-decimal document
      const inserted = await Sale.collection.insertOne({
        ...makeSalePayload(1.234567),
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const found = await Sale.findById(inserted.insertedId);
      expect(found.items[0].quantity).toBe(1.234567);

      const cancelled = await Sale.findOneAndUpdate(
        { _id: inserted.insertedId, status: "completed" },
        { $set: { status: "cancelled", cancelledAt: new Date() } },
        { returnDocument: "after", runValidators: true },
      );
      expect(cancelled.status).toBe("cancelled");
      expect(cancelled.items[0].quantity).toBe(1.234567);
    });

    test("legacy 6-decimal SalesReturn supports status change and .save()", async () => {
      const s = await Sale.create(makeSalePayload(2));
      const sr = await SalesReturn.create({
        returnNumber: `SR-M-${seq++}`,
        sale: s._id,
        invoiceNumber: s.invoiceNumber,
        customer: customer._id,
        customerName: customer.name,
        items: [
          {
            saleItemId: s.items[0]._id,
            product: product._id,
            productName: product.name,
            sku: product.sku,
            unit: unit._id,
            unitName: unit.name,
            unitSymbol: unit.symbol,
            quantity: 0.234567,
            unitPrice: 60,
            subtotal: 14.07,
            taxableAmount: 14.07,
            taxAmount: 0,
            totalAmount: 14.07,
            stockUnitCost: 40,
          },
        ],
        subtotal: 14.07,
        taxableAmount: 14.07,
        grandTotal: 14.07,
        receivableReduction: 14.07,
        customerCredit: 0,
        createdBy: user._id,
      });

      sr.status = "cancelled";
      sr.cancelledAt = new Date();
      await sr.save();
      expect(sr.status).toBe("cancelled");
    });

    test("query updates modifying quantity fields trigger validation", async () => {
      await expect(
        Product.findOneAndUpdate(
          { _id: product._id },
          { $set: { minimumStockLevel: 1.125 } },
          { runValidators: true },
        ),
      ).rejects.toThrow(/2 decimal places/i);

      const updated = await Product.findOneAndUpdate(
        { _id: product._id },
        { $set: { minimumStockLevel: 2.25 } },
        { returnDocument: "after", runValidators: true },
      );
      expect(updated.minimumStockLevel).toBe(2.25);

      const s = await Sale.create(makeSalePayload(1.5));
      await expect(
        Sale.findOneAndUpdate(
          { _id: s._id },
          { $set: { "items.0.quantity": 0.125 } },
          { runValidators: true },
        ),
      ).rejects.toThrow(/2 decimal places/i);
    });
  });
});
