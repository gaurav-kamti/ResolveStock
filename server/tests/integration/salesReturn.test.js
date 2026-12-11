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
const BusinessSettings = require("../../src/modules/settings/models/businessSettings.model");
const Voucher = require("../../src/modules/vouchers/models/voucher.model");
const PartyLedger = require("../../src/modules/parties/models/partyLedger.model");

const {
  createStockMovement,
} = require("../../src/modules/inventory/inventory.service");
const {
  createSale,
  completeSale,
  cancelSale,
} = require("../../src/modules/sales/sale.service");
const {
  createReceiptVoucher,
  cancelReceiptVoucher,
} = require("../../src/modules/vouchers/voucher.service");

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

    await BusinessSettings.findOneAndUpdate(
      { profileKey: "default" },
      {
        businessName: "SR Test Business",
        gstRegistrationType: "unregistered",
      },
      { upsert: true },
    );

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
      Voucher.deleteMany({}),
      PartyLedger.deleteMany({}),
    ]);
    await Party.findByIdAndUpdate(customer._id, {
      receivableBalance: 5000,
      payableBalance: 0,
      stateCode: "",
    });
    await BusinessSettings.findOneAndUpdate(
      { profileKey: "default" },
      {
        gstRegistrationType: "unregistered",
        gstin: "",
        stateCode: "",
      },
    );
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
      expect(rejected[0].reason).toMatchObject({ statusCode: 409 });

      const cancelMovements = await StockMovement.find({
        type: "sales_return_cancel",
        referenceId: salesReturn._id,
      });
      expect(cancelMovements).toHaveLength(1);

      const stock = await Stock.findOne({ product: product._id });
      expect(stock.quantity).toBe(10);
    });
  });

  describe("Financial integrity, credit safeguards, and concurrency", () => {
    const seedRealCompletedSale = async (quantity, unitPrice = 100) => {
      const draft = await createSale({
        customerId: customer._id,
        items: [{ product: product._id, quantity, unitPrice }],
        createdBy: user._id,
      });
      return completeSale({ saleId: draft._id, performedBy: user._id });
    };

    test("partially paid sales invoice splits return into receivableReduction and customerCredit and reverses cleanly on cancel", async () => {
      await Party.findByIdAndUpdate(customer._id, {
        receivableBalance: 0,
        payableBalance: 0,
      });
      await createStockMovement({
        productId: product._id,
        type: "opening",
        quantity: 10,
        unitCost: 80,
        performedBy: user._id,
      });

      const sale = await seedRealCompletedSale(2, 100);
      expect(sale.grandTotal).toBe(200);

      await createReceiptVoucher({
        partyId: customer._id,
        amount: 120,
        paymentMethod: "cash",
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "sales",
            documentId: sale._id,
            allocatedAmount: 120,
          },
        ],
        createdBy: user._id,
      });

      expect((await Party.findById(customer._id)).receivableBalance).toBe(80);

      const sr = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 2 }],
        createdBy: user._id,
      });

      expect(sr.grandTotal).toBe(200);
      expect(sr.receivableReduction).toBe(80);
      expect(sr.customerCredit).toBe(120);

      const custAfterReturn = await Party.findById(customer._id);
      expect(custAfterReturn.receivableBalance).toBe(0);
      expect(custAfterReturn.payableBalance).toBe(120);
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(10);

      const postLedgers = await PartyLedger.find({
        referenceId: sr._id,
        transactionType: "sales_return",
      }).lean();
      expect(postLedgers).toHaveLength(2);
      expect(
        postLedgers.some(
          (l) =>
            l.balanceType === "receivable" &&
            l.direction === "decrease" &&
            l.amount === 80,
        ),
      ).toBe(true);
      expect(
        postLedgers.some(
          (l) =>
            l.balanceType === "payable" &&
            l.direction === "increase" &&
            l.amount === 120,
        ),
      ).toBe(true);

      const cancelled = await cancelSalesReturn({
        salesReturnId: sr._id,
        reason: "Reverse partial-paid return",
        cancelledBy: user._id,
      });

      expect(cancelled.status).toBe("cancelled");
      const custAfterCancel = await Party.findById(customer._id);
      expect(custAfterCancel.receivableBalance).toBe(80);
      expect(custAfterCancel.payableBalance).toBe(0);
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(8);

      const allReturnLedgers = await PartyLedger.find({
        referenceId: sr._id,
        transactionType: "sales_return",
      }).lean();
      expect(allReturnLedgers).toHaveLength(4);
      expect(
        allReturnLedgers.filter(
          (l) => l.balanceType === "receivable" && l.direction === "increase",
        ),
      ).toHaveLength(1);
      expect(
        allReturnLedgers.filter(
          (l) => l.balanceType === "payable" && l.direction === "decrease",
        ),
      ).toHaveLength(1);
    });

    test("fully paid sales invoice creates 100% customerCredit on return and reverses cleanly on cancel", async () => {
      await Party.findByIdAndUpdate(customer._id, {
        receivableBalance: 0,
        payableBalance: 0,
      });
      await createStockMovement({
        productId: product._id,
        type: "opening",
        quantity: 10,
        unitCost: 80,
        performedBy: user._id,
      });

      const sale = await seedRealCompletedSale(2, 100);
      await createReceiptVoucher({
        partyId: customer._id,
        amount: 200,
        paymentMethod: "cash",
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "sales",
            documentId: sale._id,
            allocatedAmount: 200,
          },
        ],
        createdBy: user._id,
      });

      const sr = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });

      expect(sr.receivableReduction).toBe(0);
      expect(sr.customerCredit).toBe(100);

      const custAfterReturn = await Party.findById(customer._id);
      expect(custAfterReturn.receivableBalance).toBe(0);
      expect(custAfterReturn.payableBalance).toBe(100);
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(9);

      const postLedgers = await PartyLedger.find({
        referenceId: sr._id,
        transactionType: "sales_return",
      }).lean();
      expect(postLedgers).toHaveLength(1);
      expect(postLedgers[0]).toMatchObject({
        balanceType: "payable",
        direction: "increase",
        amount: 100,
      });

      await cancelSalesReturn({
        salesReturnId: sr._id,
        reason: "Reverse full-paid return",
        cancelledBy: user._id,
      });

      const custAfterCancel = await Party.findById(customer._id);
      expect(custAfterCancel.receivableBalance).toBe(0);
      expect(custAfterCancel.payableBalance).toBe(0);
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(8);

      const allReturnLedgers = await PartyLedger.find({
        referenceId: sr._id,
        transactionType: "sales_return",
      }).lean();
      expect(allReturnLedgers).toHaveLength(2);
    });

    test("blocks cancellation with 409 when simulated payableBalance is below customerCredit", async () => {
      await Party.findByIdAndUpdate(customer._id, {
        receivableBalance: 0,
        payableBalance: 0,
      });
      await createStockMovement({
        productId: product._id,
        type: "opening",
        quantity: 10,
        unitCost: 80,
        performedBy: user._id,
      });

      const sale = await seedRealCompletedSale(2, 100);
      await createReceiptVoucher({
        partyId: customer._id,
        amount: 200,
        paymentMethod: "cash",
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "sales",
            documentId: sale._id,
            allocatedAmount: 200,
          },
        ],
        createdBy: user._id,
      });

      const sr = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });

      expect(sr.customerCredit).toBe(100);
      // Simulate customer credit partially consumed/settled.
      await Party.findByIdAndUpdate(customer._id, { payableBalance: 50 });
      const ledgerCountBefore = await PartyLedger.countDocuments({
        party: customer._id,
      });

      await expect(
        cancelSalesReturn({
          salesReturnId: sr._id,
          reason: "Credit consumed",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect((await SalesReturn.findById(sr._id)).status).toBe("posted");
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(9);
      expect((await Party.findById(customer._id)).payableBalance).toBe(50);
      expect((await Party.findById(customer._id)).receivableBalance).toBe(0);
      expect(await PartyLedger.countDocuments({ party: customer._id })).toBe(
        ledgerCountBefore,
      );
    });

    test("blocks cancellation with 409 when a subsequent customer advance receipt exists", async () => {
      await Party.findByIdAndUpdate(customer._id, {
        receivableBalance: 0,
        payableBalance: 0,
      });
      await createStockMovement({
        productId: product._id,
        type: "opening",
        quantity: 10,
        unitCost: 80,
        performedBy: user._id,
      });

      const sale = await seedRealCompletedSale(2, 100);
      await createReceiptVoucher({
        partyId: customer._id,
        amount: 200,
        paymentMethod: "cash",
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "sales",
            documentId: sale._id,
            allocatedAmount: 200,
          },
        ],
        createdBy: user._id,
      });

      const sr = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });

      await createReceiptVoucher({
        partyId: customer._id,
        amount: 50,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const ledgerCountBefore = await PartyLedger.countDocuments({
        party: customer._id,
      });

      await expect(
        cancelSalesReturn({
          salesReturnId: sr._id,
          reason: "Blocked by later advance receipt",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect((await SalesReturn.findById(sr._id)).status).toBe("posted");
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(9);
      expect((await Party.findById(customer._id)).payableBalance).toBe(150);
      expect((await Party.findById(customer._id)).receivableBalance).toBe(0);
      expect(await PartyLedger.countDocuments({ party: customer._id })).toBe(
        ledgerCountBefore,
      );
    });

    test("blocks cancellation with 409 when a later Sales Return generated additional customer credit", async () => {
      await Party.findByIdAndUpdate(customer._id, {
        receivableBalance: 0,
        payableBalance: 0,
      });
      await createStockMovement({
        productId: product._id,
        type: "opening",
        quantity: 10,
        unitCost: 80,
        performedBy: user._id,
      });

      const sale = await seedRealCompletedSale(2, 100);
      await createReceiptVoucher({
        partyId: customer._id,
        amount: 200,
        paymentMethod: "cash",
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "sales",
            documentId: sale._id,
            allocatedAmount: 200,
          },
        ],
        createdBy: user._id,
      });

      const sr1 = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });
      const sr2 = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });

      expect(sr2.customerCredit).toBe(100);
      const ledgerCountBefore = await PartyLedger.countDocuments({
        party: customer._id,
      });

      await expect(
        cancelSalesReturn({
          salesReturnId: sr1._id,
          reason: "Blocked by later return credit",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect((await SalesReturn.findById(sr1._id)).status).toBe("posted");
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(10);
      expect((await Party.findById(customer._id)).payableBalance).toBe(200);
      expect((await Party.findById(customer._id)).receivableBalance).toBe(0);
      expect(await PartyLedger.countDocuments({ party: customer._id })).toBe(
        ledgerCountBefore,
      );
    });

    test("concurrent createSalesReturn calls against the same item prevent over-return", async () => {
      await Party.findByIdAndUpdate(customer._id, {
        receivableBalance: 0,
        payableBalance: 0,
      });
      await createStockMovement({
        productId: product._id,
        type: "opening",
        quantity: 10,
        unitCost: 80,
        performedBy: user._id,
      });

      const sale = await seedRealCompletedSale(5, 100);

      const results = await Promise.allSettled([
        createSalesReturn({
          saleId: sale._id,
          items: [{ saleItemId: sale.items[0]._id, quantity: 3 }],
          createdBy: user._id,
        }),
        createSalesReturn({
          saleId: sale._id,
          items: [{ saleItemId: sale.items[0]._id, quantity: 3 }],
          createdBy: user._id,
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toMatchObject({ statusCode: 409 });

      const postedReturns = await SalesReturn.find({
        sale: sale._id,
        status: "posted",
      }).lean();
      expect(postedReturns).toHaveLength(1);
      expect(postedReturns[0].items[0].quantity).toBe(3);

      expect((await Stock.findOne({ product: product._id })).quantity).toBe(8);
      expect(
        await StockMovement.countDocuments({ type: "sales_return" }),
      ).toBe(1);
      expect((await Party.findById(customer._id)).receivableBalance).toBe(200);
      expect(
        await PartyLedger.countDocuments({
          transactionType: "sales_return",
          party: customer._id,
        }),
      ).toBe(1);
    });
  });

  describe("Discount, GST, zero-value, and cancellation safeguards", () => {
    test("proportionally allocates discount and intra-state CGST/SGST across partial returns", async () => {
      await BusinessSettings.findOneAndUpdate(
        { profileKey: "default" },
        {
          gstRegistrationType: "regular",
          gstin: "27ABCDE1234F1Z5",
          stateCode: "27",
        },
      );
      await Party.findByIdAndUpdate(customer._id, {
        receivableBalance: 0,
        payableBalance: 0,
        stateCode: "27",
      });
      await createStockMovement({
        productId: product._id,
        type: "opening",
        quantity: 10,
        unitCost: 80,
        performedBy: user._id,
      });

      const draft = await createSale({
        customerId: customer._id,
        items: [
          {
            product: product._id,
            quantity: 2,
            unitPrice: 1000,
            discountAmount: 200,
            gstRate: 18,
          },
        ],
        createdBy: user._id,
      });
      const sale = await completeSale({
        saleId: draft._id,
        performedBy: user._id,
      });

      expect(sale.grandTotal).toBe(2124);

      const r1 = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });

      expect(r1.subtotal).toBe(1000);
      expect(r1.discountTotal).toBe(100);
      expect(r1.taxableAmount).toBe(900);
      expect(r1.totalCGST).toBe(81);
      expect(r1.totalSGST).toBe(81);
      expect(r1.totalIGST).toBe(0);
      expect(r1.taxTotal).toBe(162);
      expect(r1.grandTotal).toBe(1062);
      expect(r1.items[0]).toMatchObject({
        subtotal: 1000,
        discountAmount: 100,
        taxableAmount: 900,
        cgstAmount: 81,
        sgstAmount: 81,
        igstAmount: 0,
        taxAmount: 162,
        totalAmount: 1062,
      });

      const r2 = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });
      expect(r2.grandTotal).toBe(1062);
      expect(r1.grandTotal + r2.grandTotal).toBe(sale.grandTotal);
    });

    test("proportionally allocates discount and inter-state IGST on partial return", async () => {
      await BusinessSettings.findOneAndUpdate(
        { profileKey: "default" },
        {
          gstRegistrationType: "regular",
          gstin: "27ABCDE1234F1Z5",
          stateCode: "27",
        },
      );
      await Party.findByIdAndUpdate(customer._id, {
        receivableBalance: 0,
        payableBalance: 0,
        stateCode: "29",
      });
      await createStockMovement({
        productId: product._id,
        type: "opening",
        quantity: 10,
        unitCost: 80,
        performedBy: user._id,
      });

      const draft = await createSale({
        customerId: customer._id,
        items: [
          {
            product: product._id,
            quantity: 4,
            unitPrice: 500,
            discountAmount: 200,
            gstRate: 18,
          },
        ],
        createdBy: user._id,
      });
      const sale = await completeSale({
        saleId: draft._id,
        performedBy: user._id,
      });

      expect(sale.taxType).toBe("inter_state");
      expect(sale.grandTotal).toBe(2124);

      const sr = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });

      expect(sr.subtotal).toBe(500);
      expect(sr.discountTotal).toBe(50);
      expect(sr.taxableAmount).toBe(450);
      expect(sr.totalCGST).toBe(0);
      expect(sr.totalSGST).toBe(0);
      expect(sr.totalIGST).toBe(81);
      expect(sr.taxTotal).toBe(81);
      expect(sr.grandTotal).toBe(531);
      expect(sr.items[0]).toMatchObject({
        subtotal: 500,
        discountAmount: 50,
        taxableAmount: 450,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 81,
        taxAmount: 81,
        totalAmount: 531,
      });
    });

    test("supports zero-value Sales Return without unnecessary PartyLedger entries", async () => {
      await Party.findByIdAndUpdate(customer._id, {
        receivableBalance: 0,
        payableBalance: 0,
      });
      await createStockMovement({
        productId: product._id,
        type: "opening",
        quantity: 10,
        unitCost: 80,
        performedBy: user._id,
      });

      const draft = await createSale({
        customerId: customer._id,
        items: [
          {
            product: product._id,
            quantity: 2,
            unitPrice: 100,
            discountAmount: 200,
          },
        ],
        createdBy: user._id,
      });
      const sale = await completeSale({
        saleId: draft._id,
        performedBy: user._id,
      });
      expect(sale.grandTotal).toBe(0);
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(8);

      const sr = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 2 }],
        createdBy: user._id,
      });

      expect(sr.grandTotal).toBe(0);
      expect(sr.receivableReduction).toBe(0);
      expect(sr.customerCredit).toBe(0);
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(10);

      const custAfter = await Party.findById(customer._id);
      expect(custAfter.receivableBalance).toBe(0);
      expect(custAfter.payableBalance).toBe(0);
      expect(await PartyLedger.countDocuments({ referenceId: sr._id })).toBe(0);
    });

    test("blocks Sales Return cancellation with 409 when a subsequent sale movement exists", async () => {
      await Party.findByIdAndUpdate(customer._id, {
        receivableBalance: 0,
        payableBalance: 0,
      });
      await createStockMovement({
        productId: product._id,
        type: "opening",
        quantity: 10,
        unitCost: 80,
        performedBy: user._id,
      });

      const d1 = await createSale({
        customerId: customer._id,
        items: [{ product: product._id, quantity: 2, unitPrice: 100 }],
        createdBy: user._id,
      });
      const s1 = await completeSale({ saleId: d1._id, performedBy: user._id });

      const sr = await createSalesReturn({
        saleId: s1._id,
        items: [{ saleItemId: s1.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(9);

      const d2 = await createSale({
        customerId: customer._id,
        items: [{ product: product._id, quantity: 1, unitPrice: 100 }],
        createdBy: user._id,
      });
      await completeSale({ saleId: d2._id, performedBy: user._id });
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(8);

      const ledgerCountBefore = await PartyLedger.countDocuments({
        party: customer._id,
      });
      const custBefore = await Party.findById(customer._id);

      await expect(
        cancelSalesReturn({
          salesReturnId: sr._id,
          reason: "Subsequent sale exists",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect((await SalesReturn.findById(sr._id)).status).toBe("posted");
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(8);
      expect(
        await StockMovement.countDocuments({
          type: "sales_return_cancel",
          referenceId: sr._id,
        }),
      ).toBe(0);
      const custAfter = await Party.findById(customer._id);
      expect(custAfter.receivableBalance).toBe(custBefore.receivableBalance);
      expect(custAfter.payableBalance).toBe(custBefore.payableBalance);
      expect(await PartyLedger.countDocuments({ party: customer._id })).toBe(
        ledgerCountBefore,
      );
    });

    test("blocks Sales Return cancellation with 409 when a subsequent adjustment_out movement exists", async () => {
      await Party.findByIdAndUpdate(customer._id, {
        receivableBalance: 0,
        payableBalance: 0,
      });
      await createStockMovement({
        productId: product._id,
        type: "opening",
        quantity: 10,
        unitCost: 80,
        performedBy: user._id,
      });

      const d1 = await createSale({
        customerId: customer._id,
        items: [{ product: product._id, quantity: 2, unitPrice: 100 }],
        createdBy: user._id,
      });
      const s1 = await completeSale({ saleId: d1._id, performedBy: user._id });

      const sr = await createSalesReturn({
        saleId: s1._id,
        items: [{ saleItemId: s1.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(9);

      await createStockMovement({
        productId: product._id,
        type: "adjustment_out",
        quantity: 1,
        performedBy: user._id,
      });
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(8);

      const ledgerCountBefore = await PartyLedger.countDocuments({
        party: customer._id,
      });
      const custBefore = await Party.findById(customer._id);

      await expect(
        cancelSalesReturn({
          salesReturnId: sr._id,
          reason: "Subsequent adjustment_out exists",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect((await SalesReturn.findById(sr._id)).status).toBe("posted");
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(8);
      expect(
        await StockMovement.countDocuments({
          type: "sales_return_cancel",
          referenceId: sr._id,
        }),
      ).toBe(0);
      const custAfter = await Party.findById(customer._id);
      expect(custAfter.receivableBalance).toBe(custBefore.receivableBalance);
      expect(custAfter.payableBalance).toBe(custBefore.payableBalance);
      expect(await PartyLedger.countDocuments({ party: customer._id })).toBe(
        ledgerCountBefore,
      );
    });

    test("posted Sales Return blocks cancelSale and cancelReceiptVoucher with 409", async () => {
      await Party.findByIdAndUpdate(customer._id, {
        receivableBalance: 0,
        payableBalance: 0,
      });
      await createStockMovement({
        productId: product._id,
        type: "opening",
        quantity: 10,
        unitCost: 80,
        performedBy: user._id,
      });

      const draft = await createSale({
        customerId: customer._id,
        items: [{ product: product._id, quantity: 2, unitPrice: 100 }],
        createdBy: user._id,
      });
      const sale = await completeSale({
        saleId: draft._id,
        performedBy: user._id,
      });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 100,
        paymentMethod: "cash",
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "sales",
            documentId: sale._id,
            allocatedAmount: 100,
          },
        ],
        createdBy: user._id,
      });

      const sr = await createSalesReturn({
        saleId: sale._id,
        items: [{ saleItemId: sale.items[0]._id, quantity: 1 }],
        createdBy: user._id,
      });

      expect((await Stock.findOne({ product: product._id })).quantity).toBe(9);
      expect((await Party.findById(customer._id)).receivableBalance).toBe(0);

      await expect(
        cancelSale({
          saleId: sale._id,
          reason: "Should be blocked by posted SalesReturn",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      await expect(
        cancelReceiptVoucher({
          voucherId: voucher._id,
          reason: "Should be blocked by posted SalesReturn",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect((await Sale.findById(sale._id)).status).toBe("completed");
      expect((await Voucher.findById(voucher._id)).status).toBe("posted");
      expect((await SalesReturn.findById(sr._id)).status).toBe("posted");
      expect((await Stock.findOne({ product: product._id })).quantity).toBe(9);
      expect((await Party.findById(customer._id)).receivableBalance).toBe(0);
      expect((await Party.findById(customer._id)).payableBalance).toBe(0);
    });
  });
});
