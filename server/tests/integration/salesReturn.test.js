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

const {
  createStockMovement,
} = require("../../src/modules/inventory/inventory.service");

const { isValidNewQuantity } = require("../../src/utils/quantity");
const {
  createSalesReturnSchema,
} = require("../../src/modules/salesReturns/salesReturn.validation");
const {
  createSalesReturn,
  cancelSalesReturn,
} = require("../../src/modules/salesReturns/salesReturn.service");

describe("Sales Return integration tests (Phase 3)", () => {
  let replSet;
  let user;
  let customer;
  let product;
  let unit;
  let invSeq = 1;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    await mongoose.connect(replSet.getUri());

    user = await User.create({
      name: "Admin User",
      email: "admin@resolvestock.test",
      password: "hashed-password",
      role: "admin",
    });

    const category = await Category.create({ name: "Liquids" });
    unit = await Unit.create({ name: "Litre", symbol: "L" });

    customer = await Party.create({
      name: "Test Customer",
      type: "customer",
      receivableBalance: 5000,
      payableBalance: 0,
    });

    product = await Product.create({
      name: "Cooking Oil",
      sku: "OIL-001",
      category: category._id,
      unit: unit._id,
      purchasePrice: 80,
      sellingPrice: 100,
      gstRate: 18,
    });
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
    if (replSet) {
      await replSet.stop();
    }
  });

  beforeEach(async () => {
    await Promise.all([
      Stock.deleteMany({}),
      StockMovement.deleteMany({}),
      Sale.deleteMany({}),
      SalesReturn.deleteMany({}),
    ]);
    await Party.findByIdAndUpdate(customer._id, {
      receivableBalance: 5000,
      payableBalance: 0,
    });
  });

  const seedCompletedSale = async ({
    quantity,
    unitPrice = 100,
    discountAmount = 10,
    cgstAmount = 8.1,
    sgstAmount = 8.1,
    igstAmount = 0,
    stockAfterSale = 50,
    createMovement = true,
  }) => {
    const subtotal = Math.round(quantity * unitPrice * 100) / 100;
    const taxableAmount = Math.round((subtotal - discountAmount) * 100) / 100;
    const taxAmount =
      Math.round((cgstAmount + sgstAmount + igstAmount) * 100) / 100;
    const totalAmount = Math.round((taxableAmount + taxAmount) * 100) / 100;

    const invoiceNumber = `INV-TEST-${String(invSeq++).padStart(4, "0")}`;

    const saleDoc = {
      _id: new mongoose.Types.ObjectId(),
      invoiceNumber,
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
          quantity,
          unitPrice,
          discountAmount,
          gstRate: 18,
          cgstRate: 9,
          sgstRate: 9,
          igstRate: 0,
          taxableAmount,
          cgstAmount,
          sgstAmount,
          igstAmount,
          taxAmount,
          totalAmount,
        },
      ],
      subtotal,
      discountTotal: discountAmount,
      taxableAmount,
      totalCGST: cgstAmount,
      totalSGST: sgstAmount,
      totalIGST: igstAmount,
      taxTotal: taxAmount,
      grandTotal: totalAmount,
      status: "completed",
      completedAt: new Date(),
      createdBy: user._id,
    };

    const isLegacy = !isValidNewQuantity(quantity);
    let sale;
    if (isLegacy) {
      await Sale.collection.insertOne({
        ...saleDoc,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      sale = await Sale.findById(saleDoc._id);
    } else {
      sale = await Sale.create(saleDoc);
    }

    await Stock.create({
      product: product._id,
      quantity: stockAfterSale,
      averageCost: 80,
    });

    if (createMovement) {
      const movementDoc = {
        product: product._id,
        type: "sale",
        direction: "out",
        quantity,
        unitCost: 80,
        referenceType: "sale",
        referenceId: sale._id,
        performedBy: user._id,
      };
      if (isLegacy) {
        await StockMovement.collection.insertOne({
          ...movementDoc,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      } else {
        await StockMovement.create(movementDoc);
      }
    }

    return sale;
  };

  describe("Zod schema preliminary validation", () => {
    const validId = new mongoose.Types.ObjectId().toString();

    test.each([1, 1.5, 1.25, 0.01, 0.234567])(
      "allows valid preliminary return quantity %p",
      (qty) => {
        const res = createSalesReturnSchema.safeParse({
          body: {
            sale: validId,
            items: [{ saleItemId: validId, quantity: qty }],
          },
          params: {},
          query: {},
        });
        expect(res.success).toBe(true);
      },
    );

    test.each([0, -1, 0.1234567, NaN, Infinity, "1.25"])(
      "rejects invalid return quantity %p",
      (qty) => {
        const res = createSalesReturnSchema.safeParse({
          body: {
            sale: validId,
            items: [{ saleItemId: validId, quantity: qty }],
          },
          params: {},
          query: {},
        });
        expect(res.success).toBe(false);
      },
    );
  });

  describe("Normal and partial returns", () => {
    test("supports full return and reconciles money and stock", async () => {
      const sale = await seedCompletedSale({ quantity: 5, stockAfterSale: 10 });
      const saleItem = sale.items[0];

      const sr = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: saleItem._id, quantity: 5 }],
        createdBy: user._id,
      });

      expect(sr.items[0].quantity).toBe(5);
      expect(sr.grandTotal).toBe(sale.grandTotal);

      const stock = await Stock.findOne({ product: product._id });
      expect(stock.quantity).toBe(15);
    });

    test("supports multiple partial returns and rejects over-return", async () => {
      const sale = await seedCompletedSale({
        quantity: 10,
        stockAfterSale: 20,
      });
      const saleItem = sale.items[0];

      const r1 = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: saleItem._id, quantity: 3.25 }],
        createdBy: user._id,
      });
      const r2 = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: saleItem._id, quantity: 6.75 }],
        createdBy: user._id,
      });

      expect(r1.items[0].totalAmount + r2.items[0].totalAmount).toBeCloseTo(
        saleItem.totalAmount,
        2,
      );
      expect(
        r1.items[0].discountAmount + r2.items[0].discountAmount,
      ).toBeCloseTo(saleItem.discountAmount, 2);

      await expect(
        createSalesReturn({
          saleId: sale._id,
          items: [{ saleItemId: saleItem._id, quantity: 0.01 }],
          createdBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
    });

    test("handles 0.1 + 0.2 + 0.3 repeated partial returns without float drift", async () => {
      const sale = await seedCompletedSale({
        quantity: 0.6,
        stockAfterSale: 10,
      });
      const saleItem = sale.items[0];

      await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: saleItem._id, quantity: 0.1 }],
        createdBy: user._id,
      });
      await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: saleItem._id, quantity: 0.2 }],
        createdBy: user._id,
      });
      const r3 = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: saleItem._id, quantity: 0.3 }],
        createdBy: user._id,
      });

      expect(r3.items[0].quantity).toBe(0.3);
      const stock = await Stock.findOne({ product: product._id });
      expect(stock.quantity).toBe(10.6);

      await expect(
        createSalesReturn({
          saleId: sale._id,
          items: [{ saleItemId: saleItem._id, quantity: 0.01 }],
          createdBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
    });

    test.each([0.001, 0.125, 0.234567, 0.1234567])(
      "rejects arbitrary >2-decimal return quantity %p on a normal 2-decimal sale with 400",
      async (badQty) => {
        const sale = await seedCompletedSale({
          quantity: 10,
          stockAfterSale: 20,
        });
        const saleItem = sale.items[0];

        await expect(
          createSalesReturn({
            saleId: sale._id,
            items: [{ saleItemId: saleItem._id, quantity: badQty }],
            createdBy: user._id,
          }),
        ).rejects.toMatchObject({ statusCode: 400 });
      },
    );
  });

  describe("Legacy 6-decimal sale and return handling", () => {
    test("allows 1.00 partial return followed by exact remaining 0.234567 final return", async () => {
      const sale = await seedCompletedSale({
        quantity: 1.234567,
        unitPrice: 100,
        discountAmount: 3.46,
        cgstAmount: 10.8,
        sgstAmount: 10.8,
        stockAfterSale: 10,
      });
      const saleItem = sale.items[0];

      // First partial return (valid 2 decimals)
      const r1 = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: saleItem._id, quantity: 1.0 }],
        createdBy: user._id,
      });
      expect(r1.items[0].quantity).toBe(1);

      // Arbitrary >2-decimal partial return that is NOT the exact remaining 0.234567 must fail with 400
      await expect(
        createSalesReturn({
          saleId: sale._id,
          items: [{ saleItemId: saleItem._id, quantity: 0.234566 }],
          createdBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      // Exact final legacy remainder (0.234567) must succeed and reconcile money
      const r2 = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: saleItem._id, quantity: 0.234567 }],
        createdBy: user._id,
      });
      expect(r2.items[0].quantity).toBe(0.234567);

      expect(
        Math.round((r1.items[0].totalAmount + r2.items[0].totalAmount) * 100) /
          100,
      ).toBe(saleItem.totalAmount);

      const stock = await Stock.findOne({ product: product._id });
      expect(stock.quantity).toBe(11.234567);

      // Any further return must be rejected
      await expect(
        createSalesReturn({
          saleId: sale._id,
          items: [{ saleItemId: saleItem._id, quantity: 0.01 }],
          createdBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
    });

    test("cancelling a legacy 0.234567 sales return reverses stock and status cleanly", async () => {
      const sale = await seedCompletedSale({
        quantity: 1.234567,
        stockAfterSale: 10,
      });
      const saleItem = sale.items[0];

      await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: saleItem._id, quantity: 1.0 }],
        createdBy: user._id,
      });

      const r2 = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: saleItem._id, quantity: 0.234567 }],
        createdBy: user._id,
      });

      const cancelled = await cancelSalesReturn({
        salesReturnId: r2._id,
        reason: "Customer changed mind",
        cancelledBy: user._id,
      });

      expect(cancelled.status).toBe("cancelled");

      const stock = await Stock.findOne({ product: product._id });
      expect(stock.quantity).toBe(11);
    });
  });

  describe("Transaction atomicity", () => {
    test("failed transaction leaves no SalesReturn or StockMovement", async () => {
      // Seed sale WITHOUT original stock movement so createSalesReturn fails mid-way
      const sale = await seedCompletedSale({
        quantity: 5,
        stockAfterSale: 10,
        createMovement: false,
      });

      await expect(
        createSalesReturn({
          saleId: sale._id,
          items: [{ saleItemId: sale.items[0]._id, quantity: 1 }],
          createdBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect(await SalesReturn.countDocuments({})).toBe(0);
      expect(await StockMovement.countDocuments({})).toBe(0);
    });
  });

  describe("Stock valuation on cancellation", () => {
    test("cancelling a sales return reverses its original cost after average cost changes", async () => {
      // Initial stock after sale: 10 units at average cost ₹80.
      const sale = await seedCompletedSale({
        quantity: 2,
        stockAfterSale: 10,
      });

      // Return 1 unit at its original sale cost of ₹80.
      const salesReturn = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });

      expect(salesReturn.items[0].stockUnitCost).toBe(80);

      // Receive 1 additional unit at ₹200.
      await createStockMovement({
        productId: product._id,
        type: "purchase",
        quantity: 1,
        unitCost: 200,
        performedBy: user._id,
      });

      const beforeCancellation = await Stock.findOne({
        product: product._id,
      });

      expect(beforeCancellation.quantity).toBe(12);
      expect(beforeCancellation.averageCost).toBe(90);

      // Cancel the return. It must remove the original ₹80 cost,
      // not the current average cost of ₹90.
      await cancelSalesReturn({
        salesReturnId: salesReturn._id,
        reason: "Stock valuation regression test",
        cancelledBy: user._id,
      });

      const afterCancellation = await Stock.findOne({
        product: product._id,
      });

      expect(afterCancellation.quantity).toBe(11);
      expect(afterCancellation.averageCost).toBeCloseTo(1000 / 11, 8);

      const cancellationMovement = await StockMovement.findOne({
        product: product._id,
        type: "sales_return_cancel",
        referenceId: salesReturn._id,
      });

      expect(cancellationMovement.unitCost).toBe(80);
    });

    test("sequential double cancellation rejects with 409 and creates only one cancellation movement", async () => {
      const sale = await seedCompletedSale({
        quantity: 2,
        stockAfterSale: 10,
      });

      const salesReturn = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });

      await cancelSalesReturn({
        salesReturnId: salesReturn._id,
        reason: "First cancel",
        cancelledBy: user._id,
      });

      await expect(
        cancelSalesReturn({
          salesReturnId: salesReturn._id,
          reason: "Second cancel",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      const cancelMovements = await StockMovement.find({
        type: "sales_return_cancel",
        referenceId: salesReturn._id,
      });
      expect(cancelMovements).toHaveLength(1);
    });

    test("concurrent cancellation allows only one winner and leaves no duplicate movements", async () => {
      const sale = await seedCompletedSale({
        quantity: 2,
        stockAfterSale: 10,
      });

      const salesReturn = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });

      const results = await Promise.allSettled([
        cancelSalesReturn({
          salesReturnId: salesReturn._id,
          reason: "Concurrent cancel A",
          cancelledBy: user._id,
        }),
        cancelSalesReturn({
          salesReturnId: salesReturn._id,
          reason: "Concurrent cancel B",
          cancelledBy: user._id,
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const cancelMovements = await StockMovement.find({
        type: "sales_return_cancel",
        referenceId: salesReturn._id,
      });
      expect(cancelMovements).toHaveLength(1);

      const stock = await Stock.findOne({ product: product._id });
      expect(stock.quantity).toBe(10);
    });
  });
});
