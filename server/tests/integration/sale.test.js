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
  applyAdvanceAdjustment,
} = require("../../src/modules/vouchers/voucher.service");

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
      Voucher.deleteMany({}),
      PartyLedger.deleteMany({}),
    ]);
    await Party.findByIdAndUpdate(customer._id, {
      receivableBalance: 0,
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

  test("blocks cancellation of the invoice receiving an advance adjustment", async () => {
    await createStockMovement({
      productId: product._id,
      type: "opening",
      quantity: 10,
      unitCost: 40,
      performedBy: user._id,
    });

    const voucher = await createReceiptVoucher({
      partyId: customer._id,
      amount: 200,
      paymentMethod: "cash",
      allocationMode: "advance",
      createdBy: user._id,
    });

    expect(voucher.status).toBe("posted");
    expect(voucher.unallocatedAmount).toBe(200);

    const draftS1 = await createSale({
      customerId: customer._id,
      items: [{ product: product._id, quantity: 4, unitPrice: 50 }],
      createdBy: user._id,
    });
    const s1 = await completeSale({
      saleId: draftS1._id,
      performedBy: user._id,
    });

    expect(s1.grandTotal).toBe(200);
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(6);

    const adjustedVoucher = await applyAdvanceAdjustment({
      voucherId: voucher._id,
      documentId: s1._id,
      amount: 200,
      performedBy: user._id,
    });

    expect(adjustedVoucher.unallocatedAmount).toBe(0);
    expect(adjustedVoucher.allocations).toHaveLength(1);
    expect(adjustedVoucher.allocations[0].documentId.toString()).toBe(
      s1._id.toString(),
    );

    const ledgerCountBefore = await PartyLedger.countDocuments({
      party: customer._id,
    });

    await expect(
      cancelSale({
        saleId: s1._id,
        reason: "Should be blocked by advance allocation",
        cancelledBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect((await Sale.findById(s1._id)).status).toBe("completed");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(6);

    const customerAfter = await Party.findById(customer._id);
    expect(customerAfter.receivableBalance).toBe(0);
    expect(customerAfter.payableBalance).toBe(0);

    expect(await PartyLedger.countDocuments({ party: customer._id })).toBe(
      ledgerCountBefore,
    );
  });

  test("allows cancellation of an unrelated invoice when an advance is applied to another invoice", async () => {
    await createStockMovement({
      productId: product._id,
      type: "opening",
      quantity: 15,
      unitCost: 40,
      performedBy: user._id,
    });

    const voucher = await createReceiptVoucher({
      partyId: customer._id,
      amount: 300,
      paymentMethod: "cash",
      allocationMode: "advance",
      createdBy: user._id,
    });

    const draftS1 = await createSale({
      customerId: customer._id,
      items: [{ product: product._id, quantity: 4, unitPrice: 50 }],
      createdBy: user._id,
    });
    const s1 = await completeSale({
      saleId: draftS1._id,
      performedBy: user._id,
    });

    const draftS2 = await createSale({
      customerId: customer._id,
      items: [{ product: product._id, quantity: 6, unitPrice: 50 }],
      createdBy: user._id,
    });
    const s2 = await completeSale({
      saleId: draftS2._id,
      performedBy: user._id,
    });

    expect((await Stock.findOne({ product: product._id })).quantity).toBe(5);
    expect((await Party.findById(customer._id)).receivableBalance).toBe(500);

    await applyAdvanceAdjustment({
      voucherId: voucher._id,
      documentId: s2._id,
      amount: 300,
      performedBy: user._id,
    });

    expect((await Party.findById(customer._id)).receivableBalance).toBe(200);
    expect((await Party.findById(customer._id)).payableBalance).toBe(0);

    const cancelledS1 = await cancelSale({
      saleId: s1._id,
      reason: "Unrelated invoice cancellation",
      cancelledBy: user._id,
    });

    expect(cancelledS1.status).toBe("cancelled");
    expect((await Sale.findById(s2._id)).status).toBe("completed");
    // Only S1's 4 units are restored: 5 + 4 = 9.
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(9);

    const customerAfter = await Party.findById(customer._id);
    expect(customerAfter.receivableBalance).toBe(0);
    expect(customerAfter.payableBalance).toBe(0);

    const ledgerEntries = await PartyLedger.find({ party: customer._id }).lean();
    const netBalances = ledgerEntries.reduce(
      (acc, entry) => {
        const delta = entry.direction === "increase" ? entry.amount : -entry.amount;
        acc[entry.balanceType] = Math.round((acc[entry.balanceType] + delta) * 100) / 100;
        return acc;
      },
      { receivable: 0, payable: 0 },
    );

    expect(netBalances.receivable).toBe(0);
    expect(netBalances.payable).toBe(0);
    expect(
      ledgerEntries.some(
        (e) =>
          e.transactionType === "sale_cancel" &&
          e.referenceId.toString() === s1._id.toString() &&
          e.amount === 200,
      ),
    ).toBe(true);
  });

  test("completeSale rolls back all stock and ledger changes when a later item has insufficient stock", async () => {
    const productB = await Product.create({
      name: "Salt",
      sku: "SALT-ROLLBACK-1",
      category: product.category,
      unit: unit._id,
      purchasePrice: 20,
      sellingPrice: 30,
    });

    await createStockMovement({
      productId: product._id,
      type: "opening",
      quantity: 10,
      unitCost: 40,
      performedBy: user._id,
    });

    await createStockMovement({
      productId: productB._id,
      type: "opening",
      quantity: 2,
      unitCost: 20,
      performedBy: user._id,
    });

    const draft = await createSale({
      customerId: customer._id,
      items: [
        { product: product._id, quantity: 3, unitPrice: 50 },
        { product: productB._id, quantity: 5, unitPrice: 30 },
      ],
      createdBy: user._id,
    });

    await expect(
      completeSale({
        saleId: draft._id,
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect((await Sale.findById(draft._id)).status).toBe("draft");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(10);
    expect((await Stock.findOne({ product: productB._id })).quantity).toBe(2);
    expect(
      await StockMovement.countDocuments({
        type: "sale",
        referenceId: draft._id,
      }),
    ).toBe(0);
    expect(
      await PartyLedger.countDocuments({ referenceId: draft._id }),
    ).toBe(0);

    const customerAfter = await Party.findById(customer._id);
    expect(customerAfter.receivableBalance).toBe(0);
    expect(customerAfter.payableBalance).toBe(0);
  });

  test("deducts discount before GST calculation", async () => {
    await BusinessSettings.findOneAndUpdate(
      { profileKey: "default" },
      {
        gstRegistrationType: "regular",
        gstin: "27ABCDE1234F1Z5",
        stateCode: "27",
      },
    );

    const sale = await createSale({
      customerId: customer._id,
      placeOfSupplyStateCode: "27",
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

    expect(sale.subtotal).toBe(2000);
    expect(sale.discountTotal).toBe(200);
    expect(sale.taxableAmount).toBe(1800);
    expect(sale.totalCGST).toBe(162);
    expect(sale.totalSGST).toBe(162);
    expect(sale.totalIGST).toBe(0);
    expect(sale.taxTotal).toBe(324);
    expect(sale.grandTotal).toBe(2124);

    expect(sale.items[0].taxableAmount).toBe(1800);
    expect(sale.items[0].cgstAmount).toBe(162);
    expect(sale.items[0].sgstAmount).toBe(162);
    expect(sale.items[0].igstAmount).toBe(0);
    expect(sale.items[0].taxAmount).toBe(324);
    expect(sale.items[0].totalAmount).toBe(2124);
  });

  test("rejects discount greater than item subtotal with 400", async () => {
    await expect(
      createSale({
        customerId: customer._id,
        items: [
          {
            product: product._id,
            quantity: 2,
            unitPrice: 1000,
            discountAmount: 2001,
          },
        ],
        createdBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(await Sale.countDocuments({})).toBe(0);
    expect(await Stock.countDocuments({})).toBe(0);
    expect(await StockMovement.countDocuments({})).toBe(0);
    expect(await PartyLedger.countDocuments({})).toBe(0);
  });

  test("calculates regular GST intra-state invoice with CGST and SGST", async () => {
    await BusinessSettings.findOneAndUpdate(
      { profileKey: "default" },
      {
        gstRegistrationType: "regular",
        gstin: "27ABCDE1234F1Z5",
        stateCode: "27",
      },
    );
    await Party.findByIdAndUpdate(customer._id, { stateCode: "27" });

    const sale = await createSale({
      customerId: customer._id,
      items: [
        {
          product: product._id,
          quantity: 1,
          unitPrice: 1000,
          gstRate: 18,
        },
      ],
      createdBy: user._id,
    });

    expect(sale.documentType).toBe("tax_invoice");
    expect(sale.taxType).toBe("intra_state");
    expect(sale.gstRegistrationType).toBe("regular");
    expect(sale.items[0].cgstRate).toBe(9);
    expect(sale.items[0].sgstRate).toBe(9);
    expect(sale.items[0].igstRate).toBe(0);
    expect(sale.taxableAmount).toBe(1000);
    expect(sale.totalCGST).toBe(90);
    expect(sale.totalSGST).toBe(90);
    expect(sale.totalIGST).toBe(0);
    expect(sale.taxTotal).toBe(180);
    expect(sale.grandTotal).toBe(1180);
  });

  test("calculates regular GST inter-state invoice with IGST and respects placeOfSupplyStateCode override", async () => {
    await BusinessSettings.findOneAndUpdate(
      { profileKey: "default" },
      {
        gstRegistrationType: "regular",
        gstin: "27ABCDE1234F1Z5",
        stateCode: "27",
      },
    );
    await Party.findByIdAndUpdate(customer._id, { stateCode: "27" });

    const sale = await createSale({
      customerId: customer._id,
      placeOfSupplyStateCode: "29",
      items: [
        {
          product: product._id,
          quantity: 1,
          unitPrice: 1000,
          gstRate: 18,
        },
      ],
      createdBy: user._id,
    });

    expect(sale.documentType).toBe("tax_invoice");
    expect(sale.taxType).toBe("inter_state");
    expect(sale.placeOfSupplyStateCode).toBe("29");
    expect(sale.items[0].igstRate).toBe(18);
    expect(sale.items[0].cgstRate).toBe(0);
    expect(sale.items[0].sgstRate).toBe(0);
    expect(sale.taxableAmount).toBe(1000);
    expect(sale.totalIGST).toBe(180);
    expect(sale.totalCGST).toBe(0);
    expect(sale.totalSGST).toBe(0);
    expect(sale.taxTotal).toBe(180);
    expect(sale.grandTotal).toBe(1180);
  });

  test("creates composition business sale as bill_of_supply with zero GST", async () => {
    await BusinessSettings.findOneAndUpdate(
      { profileKey: "default" },
      { gstRegistrationType: "composition" },
    );

    const sale = await createSale({
      customerId: customer._id,
      items: [
        {
          product: product._id,
          quantity: 2,
          unitPrice: 500,
          gstRate: 18,
        },
      ],
      createdBy: user._id,
    });

    expect(sale.documentType).toBe("bill_of_supply");
    expect(sale.taxType).toBe("not_applicable");
    expect(sale.gstRegistrationType).toBe("composition");
    expect(sale.taxableAmount).toBe(1000);
    expect(sale.totalCGST).toBe(0);
    expect(sale.totalSGST).toBe(0);
    expect(sale.totalIGST).toBe(0);
    expect(sale.taxTotal).toBe(0);
    expect(sale.grandTotal).toBe(1000);
  });

  test("creates unregistered business sale as sales_invoice with zero GST", async () => {
    await BusinessSettings.findOneAndUpdate(
      { profileKey: "default" },
      { gstRegistrationType: "unregistered" },
    );

    const sale = await createSale({
      customerId: customer._id,
      items: [
        {
          product: product._id,
          quantity: 2,
          unitPrice: 500,
          gstRate: 18,
        },
      ],
      createdBy: user._id,
    });

    expect(sale.documentType).toBe("sales_invoice");
    expect(sale.taxType).toBe("not_applicable");
    expect(sale.gstRegistrationType).toBe("unregistered");
    expect(sale.taxableAmount).toBe(1000);
    expect(sale.totalCGST).toBe(0);
    expect(sale.totalSGST).toBe(0);
    expect(sale.totalIGST).toBe(0);
    expect(sale.taxTotal).toBe(0);
    expect(sale.grandTotal).toBe(1000);
  });

  test("completeSale rejects an already completed sale with 400", async () => {
    await createStockMovement({
      productId: product._id,
      type: "opening",
      quantity: 10,
      unitCost: 40,
      performedBy: user._id,
    });

    const draft = await createSale({
      customerId: customer._id,
      items: [{ product: product._id, quantity: 2, unitPrice: 50 }],
      createdBy: user._id,
    });
    const completed = await completeSale({
      saleId: draft._id,
      performedBy: user._id,
    });

    await expect(
      completeSale({
        saleId: completed._id,
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect((await Sale.findById(completed._id)).status).toBe("completed");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(8);
    expect(
      await StockMovement.countDocuments({
        type: "sale",
        referenceId: completed._id,
      }),
    ).toBe(1);
    expect(
      await PartyLedger.countDocuments({
        transactionType: "sale",
        referenceId: completed._id,
      }),
    ).toBe(1);
    expect((await Party.findById(customer._id)).receivableBalance).toBe(100);
  });

  test("completeSale rejects a cancelled sale with 400", async () => {
    await createStockMovement({
      productId: product._id,
      type: "opening",
      quantity: 10,
      unitCost: 40,
      performedBy: user._id,
    });

    const draft = await createSale({
      customerId: customer._id,
      items: [{ product: product._id, quantity: 2, unitPrice: 50 }],
      createdBy: user._id,
    });
    await completeSale({ saleId: draft._id, performedBy: user._id });
    await cancelSale({
      saleId: draft._id,
      reason: "Cancelled before second complete",
      cancelledBy: user._id,
    });

    await expect(
      completeSale({
        saleId: draft._id,
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect((await Sale.findById(draft._id)).status).toBe("cancelled");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(10);
    expect(
      await StockMovement.countDocuments({
        type: "sale",
        referenceId: draft._id,
      }),
    ).toBe(1);
    expect(
      await PartyLedger.countDocuments({
        transactionType: "sale",
        referenceId: draft._id,
      }),
    ).toBe(1);
    expect((await Party.findById(customer._id)).receivableBalance).toBe(0);
  });

  test("cancelSale rejects a draft sale with 400", async () => {
    const draft = await createSale({
      customerId: customer._id,
      items: [{ product: product._id, quantity: 2, unitPrice: 50 }],
      createdBy: user._id,
    });

    await expect(
      cancelSale({
        saleId: draft._id,
        reason: "Cannot cancel draft",
        cancelledBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect((await Sale.findById(draft._id)).status).toBe("draft");
    expect(
      await StockMovement.countDocuments({ referenceId: draft._id }),
    ).toBe(0);
    expect(
      await PartyLedger.countDocuments({ referenceId: draft._id }),
    ).toBe(0);
    expect((await Party.findById(customer._id)).receivableBalance).toBe(0);
  });

  test("cancelSale rejects an already cancelled sale with 400", async () => {
    await createStockMovement({
      productId: product._id,
      type: "opening",
      quantity: 10,
      unitCost: 40,
      performedBy: user._id,
    });

    const draft = await createSale({
      customerId: customer._id,
      items: [{ product: product._id, quantity: 2, unitPrice: 50 }],
      createdBy: user._id,
    });
    await completeSale({ saleId: draft._id, performedBy: user._id });
    await cancelSale({
      saleId: draft._id,
      reason: "First cancel",
      cancelledBy: user._id,
    });

    await expect(
      cancelSale({
        saleId: draft._id,
        reason: "Duplicate cancel",
        cancelledBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect((await Sale.findById(draft._id)).status).toBe("cancelled");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(10);
    expect(
      await StockMovement.countDocuments({
        type: "sales_cancel",
        referenceId: draft._id,
      }),
    ).toBe(1);
    expect(
      await PartyLedger.countDocuments({
        transactionType: "sale_cancel",
        referenceId: draft._id,
      }),
    ).toBe(1);
    expect((await Party.findById(customer._id)).receivableBalance).toBe(0);
  });

  test("concurrent completeSale completes the sale and deducts stock exactly once", async () => {
    await createStockMovement({
      productId: product._id,
      type: "opening",
      quantity: 10,
      unitCost: 40,
      performedBy: user._id,
    });

    const draft = await createSale({
      customerId: customer._id,
      items: [{ product: product._id, quantity: 4, unitPrice: 50 }],
      createdBy: user._id,
    });

    const results = await Promise.allSettled([
      completeSale({ saleId: draft._id, performedBy: user._id }),
      completeSale({ saleId: draft._id, performedBy: user._id }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);

    expect((await Sale.findById(draft._id)).status).toBe("completed");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(6);
    expect(
      await StockMovement.countDocuments({
        type: "sale",
        referenceId: draft._id,
      }),
    ).toBe(1);
    expect(
      await PartyLedger.countDocuments({
        transactionType: "sale",
        referenceId: draft._id,
      }),
    ).toBe(1);
    expect((await Party.findById(customer._id)).receivableBalance).toBe(200);
  });

  test("concurrent cancelSale cancels the sale and restores stock exactly once", async () => {
    await createStockMovement({
      productId: product._id,
      type: "opening",
      quantity: 10,
      unitCost: 40,
      performedBy: user._id,
    });

    const draft = await createSale({
      customerId: customer._id,
      items: [{ product: product._id, quantity: 4, unitPrice: 50 }],
      createdBy: user._id,
    });
    await completeSale({ saleId: draft._id, performedBy: user._id });

    const results = await Promise.allSettled([
      cancelSale({
        saleId: draft._id,
        reason: "Concurrent cancel A",
        cancelledBy: user._id,
      }),
      cancelSale({
        saleId: draft._id,
        reason: "Concurrent cancel B",
        cancelledBy: user._id,
      }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);

    expect((await Sale.findById(draft._id)).status).toBe("cancelled");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(10);
    expect(
      await StockMovement.countDocuments({
        type: "sales_cancel",
        referenceId: draft._id,
      }),
    ).toBe(1);
    expect(
      await PartyLedger.countDocuments({
        transactionType: "sale_cancel",
        referenceId: draft._id,
      }),
    ).toBe(1);
    expect((await Party.findById(customer._id)).receivableBalance).toBe(0);
  });
});
