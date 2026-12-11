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
const PartyLedger = require("../../src/modules/parties/models/partyLedger.model");

const {
  createPaymentVoucher,
  applyAdvanceAdjustment,
} = require("../../src/modules/vouchers/voucher.service");

const {
  createPurchase,
  receivePurchase,
  cancelPurchase,
} = require("../../src/modules/purchases/purchase.service");

const {
  createPurchaseReturn,
} = require("../../src/modules/purchaseReturns/purchaseReturn.service");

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
      Voucher.deleteMany({}),
      PartyLedger.deleteMany({}),
      PurchaseReturn.deleteMany({}),
    ]);

    await Party.findByIdAndUpdate(supplier._id, {
      payableBalance: 0,
      receivableBalance: 0,
    });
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

  test("preserves full unit-cost precision for purchase inventory valuation", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 3, unitPrice: 100 / 3 }],
      createdBy: user._id,
    });

    await receivePurchase({
      purchaseId: purchase._id,
      performedBy: user._id,
    });

    const stock = await Stock.findOne({ product: product._id });

    const movement = await StockMovement.findOne({
      referenceId: purchase._id,
      type: "purchase",
    });

    expect(stock.quantity).toBe(3);
    expect(movement.unitCost).toBeCloseTo(100 / 3, 10);
    expect(stock.averageCost).toBeCloseTo(100 / 3, 10);
    expect(stock.quantity * stock.averageCost).toBeCloseTo(100, 8);

    expect(purchase.grandTotal).toBe(100);

    const cancelled = await cancelPurchase({
      purchaseId: purchase._id,
      reason: "Unit cost precision test",
      performedBy: user._id,
    });

    expect(cancelled.status).toBe("cancelled");

    const finalStock = await Stock.findOne({ product: product._id });

    expect(finalStock.quantity).toBe(0);
  });

  test("transaction rollback leaves no StockMovement when receivePurchase fails", async () => {
    const p = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 2.25, unitPrice: 40 }],
      createdBy: user._id,
    });

    // Deactivate supplier so receivePurchase fails.
    await Party.findByIdAndUpdate(supplier._id, { isActive: false });

    await expect(
      receivePurchase({ purchaseId: p._id, performedBy: user._id }),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(await StockMovement.countDocuments({})).toBe(0);

    await Party.findByIdAndUpdate(supplier._id, { isActive: true });
  });

  test("rejects receiving a purchase that is already received", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 2, unitPrice: 50 }],
      createdBy: user._id,
    });

    await receivePurchase({
      purchaseId: purchase._id,
      performedBy: user._id,
    });

    await expect(
      receivePurchase({
        purchaseId: purchase._id,
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(
      await StockMovement.countDocuments({
        referenceId: purchase._id,
        type: "purchase",
      }),
    ).toBe(1);

    expect((await Stock.findOne({ product: product._id })).quantity).toBe(2);
    expect((await Party.findById(supplier._id)).payableBalance).toBe(100);
    expect(
      await PartyLedger.countDocuments({
        referenceId: purchase._id,
        transactionType: "purchase",
      }),
    ).toBe(1);
  });

  test("rejects receiving a cancelled purchase", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 2, unitPrice: 50 }],
      createdBy: user._id,
    });

    await cancelPurchase({
      purchaseId: purchase._id,
      reason: "Test cancellation",
      performedBy: user._id,
    });

    await expect(
      receivePurchase({
        purchaseId: purchase._id,
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(await StockMovement.countDocuments({})).toBe(0);
    expect(await PartyLedger.countDocuments({})).toBe(0);
    expect(await Stock.countDocuments({})).toBe(0);
    expect((await Purchase.findById(purchase._id)).status).toBe("cancelled");
  });

  test("cancelling a draft purchase creates no stock or ledger entries", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 2, unitPrice: 50 }],
      createdBy: user._id,
    });

    const cancelled = await cancelPurchase({
      purchaseId: purchase._id,
      reason: "Draft cancelled",
      performedBy: user._id,
    });

    expect(cancelled.status).toBe("cancelled");
    expect(await StockMovement.countDocuments({})).toBe(0);
    expect(await PartyLedger.countDocuments({})).toBe(0);
    expect(await Stock.countDocuments({})).toBe(0);
    expect((await Party.findById(supplier._id)).payableBalance).toBe(0);
  });

  test("concurrent receiving processes a draft purchase only once", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 2, unitPrice: 50 }],
      createdBy: user._id,
    });

    const results = await Promise.allSettled([
      receivePurchase({
        purchaseId: purchase._id,
        performedBy: user._id,
      }),
      receivePurchase({
        purchaseId: purchase._id,
        performedBy: user._id,
      }),
    ]);

    const successes = results.filter((result) => result.status === "fulfilled");
    const failures = results.filter((result) => result.status === "rejected");

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);

    const finalPurchase = await Purchase.findById(purchase._id);
    const finalStock = await Stock.findOne({ product: product._id });
    const finalSupplier = await Party.findById(supplier._id);

    expect(finalPurchase.status).toBe("received");
    expect(finalStock.quantity).toBe(2);
    expect(finalSupplier.payableBalance).toBe(100);

    expect(
      await StockMovement.countDocuments({
        referenceId: purchase._id,
        type: "purchase",
      }),
    ).toBe(1);

    expect(
      await PartyLedger.countDocuments({
        referenceId: purchase._id,
        transactionType: "purchase",
      }),
    ).toBe(1);
  });

  test("blocks cancellation when supplier payable balance is insufficient", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 2, unitPrice: 50 }],
      createdBy: user._id,
    });

    await receivePurchase({
      purchaseId: purchase._id,
      performedBy: user._id,
    });

    // Simulate an inconsistent or reduced supplier payable balance.
    await Party.findByIdAndUpdate(supplier._id, {
      payableBalance: 50,
    });

    await expect(
      cancelPurchase({
        purchaseId: purchase._id,
        reason: "Insufficient payable test",
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    const finalPurchase = await Purchase.findById(purchase._id);

    expect(finalPurchase.status).toBe("received");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(2);
    expect((await Party.findById(supplier._id)).payableBalance).toBe(50);

    expect(
      await StockMovement.countDocuments({
        referenceId: purchase._id,
        type: "purchase_cancel",
      }),
    ).toBe(0);

    expect(
      await PartyLedger.countDocuments({
        referenceId: purchase._id,
        transactionType: "purchase_cancel",
      }),
    ).toBe(0);
  });

  test("zero-total purchase creates no supplier ledger entry", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 2, unitPrice: 0 }],
      createdBy: user._id,
    });

    expect(purchase.grandTotal).toBe(0);

    await receivePurchase({
      purchaseId: purchase._id,
      performedBy: user._id,
    });

    expect((await Purchase.findById(purchase._id)).status).toBe("received");
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(2);
    expect((await Party.findById(supplier._id)).payableBalance).toBe(0);

    expect(
      await PartyLedger.countDocuments({
        referenceId: purchase._id,
        transactionType: "purchase",
      }),
    ).toBe(0);

    expect(
      await StockMovement.countDocuments({
        referenceId: purchase._id,
        type: "purchase",
      }),
    ).toBe(1);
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

  test("blocks cancellation when an older advance voucher is allocated after purchase receipt", async () => {
    // 1. Create an advance voucher before the purchase exists.
    const voucher = await createPaymentVoucher({
      partyId: supplier._id,
      amount: 100,
      paymentMethod: "cash",
      allocationMode: "advance",
      createdBy: user._id,
    });

    expect(voucher.status).toBe("posted");
    expect(voucher.unallocatedAmount).toBe(100);
    expect(voucher.allocations).toHaveLength(0);

    // 2. Create and receive a purchase after voucher creation.
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 1, unitPrice: 100 }],
      createdBy: user._id,
    });

    await receivePurchase({
      purchaseId: purchase._id,
      performedBy: user._id,
    });

    const receivedPurchase = await Purchase.findById(purchase._id);

    // Confirm voucher was created before purchase receipt.
    expect(voucher.createdAt.getTime()).toBeLessThan(
      receivedPurchase.receivedAt.getTime(),
    );

    // 3. Allocate the old advance to the received purchase.
    const adjustedVoucher = await applyAdvanceAdjustment({
      voucherId: voucher._id,
      documentId: purchase._id,
      amount: 100,
      performedBy: user._id,
    });

    expect(adjustedVoucher.unallocatedAmount).toBe(0);
    expect(adjustedVoucher.allocations).toHaveLength(1);
    expect(adjustedVoucher.allocations[0].documentId.toString()).toBe(
      purchase._id.toString(),
    );

    // 4. Cancellation must be blocked.
    await expect(
      cancelPurchase({
        purchaseId: purchase._id,
        reason: "Regression test",
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    // 5. Verify purchase and stock remain unchanged.
    const purchaseAfterCancelAttempt = await Purchase.findById(purchase._id);
    const stockAfterCancelAttempt = await Stock.findOne({
      product: product._id,
    });

    expect(purchaseAfterCancelAttempt.status).toBe("received");
    expect(stockAfterCancelAttempt.quantity).toBe(1);
  });

  test("calculates intra-state GST and reverses payable correctly on cancellation", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "intra_state",
      items: [
        {
          product: product._id,
          quantity: 1,
          unitPrice: 100,
          gstRate: 18,
        },
      ],
      createdBy: user._id,
    });

    expect(purchase.items[0].taxableAmount).toBe(100);
    expect(purchase.items[0].cgstRate).toBe(9);
    expect(purchase.items[0].sgstRate).toBe(9);
    expect(purchase.items[0].igstRate).toBe(0);
    expect(purchase.items[0].cgstAmount).toBe(9);
    expect(purchase.items[0].sgstAmount).toBe(9);
    expect(purchase.items[0].igstAmount).toBe(0);

    expect(purchase.totalCGST).toBe(9);
    expect(purchase.totalSGST).toBe(9);
    expect(purchase.totalIGST).toBe(0);
    expect(purchase.taxTotal).toBe(18);
    expect(purchase.grandTotal).toBe(118);

    await receivePurchase({
      purchaseId: purchase._id,
      performedBy: user._id,
    });

    expect((await Party.findById(supplier._id)).payableBalance).toBe(118);

    const ledgerEntry = await PartyLedger.findOne({
      referenceId: purchase._id,
      transactionType: "purchase",
    });

    expect(ledgerEntry.amount).toBe(118);
    expect(ledgerEntry.direction).toBe("increase");

    const cancelled = await cancelPurchase({
      purchaseId: purchase._id,
      reason: "GST cancellation test",
      performedBy: user._id,
    });

    expect(cancelled.status).toBe("cancelled");
    expect((await Party.findById(supplier._id)).payableBalance).toBe(0);

    const ledgerEntries = await PartyLedger.find({
      referenceId: purchase._id,
    }).sort({ createdAt: 1 });

    expect(ledgerEntries).toHaveLength(2);
    expect(ledgerEntries[1].amount).toBe(118);
    expect(ledgerEntries[1].direction).toBe("decrease");
  });

  test("calculates inter-state GST as IGST only", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "inter_state",
      items: [
        {
          product: product._id,
          quantity: 1,
          unitPrice: 100,
          gstRate: 18,
        },
      ],
      createdBy: user._id,
    });

    expect(purchase.items[0].taxableAmount).toBe(100);
    expect(purchase.items[0].cgstRate).toBe(0);
    expect(purchase.items[0].sgstRate).toBe(0);
    expect(purchase.items[0].igstRate).toBe(18);

    expect(purchase.items[0].cgstAmount).toBe(0);
    expect(purchase.items[0].sgstAmount).toBe(0);
    expect(purchase.items[0].igstAmount).toBe(18);

    expect(purchase.totalCGST).toBe(0);
    expect(purchase.totalSGST).toBe(0);
    expect(purchase.totalIGST).toBe(18);
    expect(purchase.taxTotal).toBe(18);
    expect(purchase.grandTotal).toBe(118);
  });

  test("rejects supplier-entered GST amount that does not match calculation", async () => {
    await expect(
      createPurchase({
        supplierId: supplier._id,
        taxType: "intra_state",
        items: [
          {
            product: product._id,
            quantity: 1,
            unitPrice: 100,
            gstRate: 18,
            cgstAmount: 10,
            sgstAmount: 9,
          },
        ],
        createdBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(await Purchase.countDocuments({})).toBe(0);
  });

  test("includes GST in inventory cost only when input tax credit is ineligible", async () => {
    const recoverablePurchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "intra_state",
      items: [
        {
          product: product._id,
          quantity: 1,
          unitPrice: 100,
          gstRate: 18,
          inputTaxCreditEligible: true,
        },
      ],
      createdBy: user._id,
    });

    await receivePurchase({
      purchaseId: recoverablePurchase._id,
      performedBy: user._id,
    });

    const recoverableStock = await Stock.findOne({ product: product._id });

    expect(recoverableStock.averageCost).toBe(100);
    expect((await Party.findById(supplier._id)).payableBalance).toBe(118);

    await cancelPurchase({
      purchaseId: recoverablePurchase._id,
      reason: "ITC costing test",
      performedBy: user._id,
    });

    const nonRecoverablePurchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "intra_state",
      items: [
        {
          product: product._id,
          quantity: 1,
          unitPrice: 100,
          gstRate: 18,
          inputTaxCreditEligible: false,
        },
      ],
      createdBy: user._id,
    });

    await receivePurchase({
      purchaseId: nonRecoverablePurchase._id,
      performedBy: user._id,
    });

    const nonRecoverableStock = await Stock.findOne({ product: product._id });

    expect(nonRecoverableStock.averageCost).toBe(118);
    expect((await Party.findById(supplier._id)).payableBalance).toBe(118);
  });

  test("blocks purchase cancellation when stock has a subsequent outgoing movement", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 5, unitPrice: 40 }],
      createdBy: user._id,
    });

    await receivePurchase({
      purchaseId: purchase._id,
      performedBy: user._id,
    });

    const stockAfterReceipt = await Stock.findOne({
      product: product._id,
    });

    expect(stockAfterReceipt.quantity).toBe(5);

    // Simulate one unit being issued after the purchase receipt.
    await Stock.findOneAndUpdate(
      { product: product._id },
      { $inc: { quantity: -1 } },
    );

    await StockMovement.create({
      product: product._id,
      type: "adjustment_out",
      direction: "out",
      quantity: 1,
      unitCost: stockAfterReceipt.averageCost,
      referenceType: "adjustment",
      performedBy: user._id,
      note: "Test outgoing stock movement",
      createdAt: new Date(Date.now() + 60_000),
    });

    const stockBeforeCancel = await Stock.findOne({
      product: product._id,
    });

    expect(stockBeforeCancel.quantity).toBe(4);

    // Cancellation must be blocked because stock was issued later.
    await expect(
      cancelPurchase({
        purchaseId: purchase._id,
        reason: "Outgoing movement protection test",
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining(
        "later stock has been issued or adjusted",
      ),
    });

    // Verify the failed cancellation changed nothing.
    const purchaseAfterCancel = await Purchase.findById(purchase._id);
    const stockAfterCancel = await Stock.findOne({
      product: product._id,
    });
    const cancelMovementCount = await StockMovement.countDocuments({
      type: "purchase_cancel",
      referenceId: purchase._id,
    });
    const supplierAfterCancel = await Party.findById(supplier._id);

    expect(purchaseAfterCancel.status).toBe("received");
    expect(stockAfterCancel.quantity).toBe(4);
    expect(cancelMovementCount).toBe(0);
    expect(supplierAfterCancel.payableBalance).toBe(200);
  });

  test("blocks purchase cancellation when original stock movement quantity does not match purchase quantity", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 5, unitPrice: 40 }],
      createdBy: user._id,
    });

    await receivePurchase({
      purchaseId: purchase._id,
      performedBy: user._id,
    });

    // Simulate corrupted original movement data.
    await StockMovement.updateOne(
      {
        referenceType: "purchase",
        referenceId: purchase._id,
        product: product._id,
        type: "purchase",
      },
      { $set: { quantity: 4 } },
    );

    const stockBeforeCancel = await Stock.findOne({
      product: product._id,
    });

    await expect(
      cancelPurchase({
        purchaseId: purchase._id,
        reason: "Movement quantity mismatch test",
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining(
        "Original stock movement quantity does not match purchase quantity",
      ),
    });

    const purchaseAfterCancel = await Purchase.findById(purchase._id);
    const stockAfterCancel = await Stock.findOne({
      product: product._id,
    });
    const supplierAfterCancel = await Party.findById(supplier._id);

    expect(purchaseAfterCancel.status).toBe("received");
    expect(stockAfterCancel.quantity).toBe(stockBeforeCancel.quantity);
    expect(supplierAfterCancel.payableBalance).toBe(200);

    expect(
      await StockMovement.countDocuments({
        type: "purchase_cancel",
        referenceId: purchase._id,
      }),
    ).toBe(0);
  });

  test("uses original movement values to calculate weighted cancellation cost", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [
        { product: product._id, quantity: 2, unitPrice: 40 },
        { product: product._id, quantity: 3, unitPrice: 60 },
      ],
      createdBy: user._id,
    });

    await receivePurchase({
      purchaseId: purchase._id,
      performedBy: user._id,
    });

    // Original value = (2 × 40) + (3 × 60) = 260.
    // Original quantity = 5.
    // Weighted unit cost = 260 / 5 = 52.
    const originalMovements = await StockMovement.find({
      referenceType: "purchase",
      referenceId: purchase._id,
      type: "purchase",
    });

    expect(originalMovements).toHaveLength(2);

    const cancelled = await cancelPurchase({
      purchaseId: purchase._id,
      reason: "Weighted cancellation value test",
      performedBy: user._id,
    });

    expect(cancelled.status).toBe("cancelled");

    const cancellationMovement = await StockMovement.findOne({
      type: "purchase_cancel",
      referenceId: purchase._id,
    });

    expect(cancellationMovement).not.toBeNull();
    expect(cancellationMovement.quantity).toBe(5);
    expect(cancellationMovement.unitCost).toBe(52);

    expect((await Stock.findOne({ product: product._id })).quantity).toBe(0);
  });

  test("prevents duplicate purchase cancellation and duplicate financial or stock reversal", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 5, unitPrice: 40 }],
      createdBy: user._id,
    });

    await receivePurchase({
      purchaseId: purchase._id,
      performedBy: user._id,
    });

    // First cancellation should succeed.
    const firstCancellation = await cancelPurchase({
      purchaseId: purchase._id,
      reason: "First cancellation",
      performedBy: user._id,
    });

    expect(firstCancellation.status).toBe("cancelled");

    const stockAfterFirstCancel = await Stock.findOne({
      product: product._id,
    });
    const supplierAfterFirstCancel = await Party.findById(supplier._id);
    const ledgerCountAfterFirstCancel = await PartyLedger.countDocuments({
      referenceId: purchase._id,
      transactionType: "purchase_cancel",
    });

    expect(stockAfterFirstCancel.quantity).toBe(0);
    expect(supplierAfterFirstCancel.payableBalance).toBe(0);
    expect(ledgerCountAfterFirstCancel).toBe(1);

    // Second cancellation must be rejected.
    await expect(
      cancelPurchase({
        purchaseId: purchase._id,
        reason: "Duplicate cancellation attempt",
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
    });

    // No duplicate stock or financial reversal should exist.
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(0);
    expect((await Party.findById(supplier._id)).payableBalance).toBe(0);

    expect(
      await StockMovement.countDocuments({
        type: "purchase_cancel",
        referenceId: purchase._id,
      }),
    ).toBe(1);

    expect(
      await PartyLedger.countDocuments({
        referenceId: purchase._id,
        transactionType: "purchase_cancel",
      }),
    ).toBe(1);

    expect((await Purchase.findById(purchase._id)).status).toBe("cancelled");
  });

  test("allocates additional costs proportionally and preserves the exact total", async () => {
    const secondProduct = await Product.create({
      name: "Rice",
      sku: "RICE-1",
      category: product.category,
      unit: product.unit,
      purchasePrice: 100,
      sellingPrice: 150,
    });

    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [
        { product: product._id, quantity: 1, unitPrice: 100 },
        { product: secondProduct._id, quantity: 1, unitPrice: 200 },
      ],
      additionalCosts: [{ name: "Transport", amount: 10 }],
      createdBy: user._id,
    });

    expect(purchase.additionalCostTotal).toBe(10);
    expect(purchase.items[0].additionalCostAllocated).toBe(3.33);
    expect(purchase.items[1].additionalCostAllocated).toBe(6.67);

    const allocatedTotal = purchase.items.reduce(
      (total, item) => total + item.additionalCostAllocated,
      0,
    );

    expect(allocatedTotal).toBe(10);
  });

  test("includes allocated additional costs in inventory cost but not supplier payable", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 1, unitPrice: 100 }],
      additionalCosts: [{ name: "Transport", amount: 10 }],
      createdBy: user._id,
    });

    expect(purchase.grandTotal).toBe(100);
    expect(purchase.additionalCostTotal).toBe(10);

    await receivePurchase({
      purchaseId: purchase._id,
      performedBy: user._id,
    });

    const stock = await Stock.findOne({ product: product._id });
    const updatedSupplier = await Party.findById(supplier._id);

    expect(stock.quantity).toBe(1);
    expect(stock.averageCost).toBe(110);
    expect(updatedSupplier.payableBalance).toBe(100);
  });

  test("allocates additional costs only to items with positive taxable value", async () => {
    const secondProduct = await Product.create({
      name: "Rice",
      sku: "RICE-2",
      category: product.category,
      unit: product.unit,
      purchasePrice: 100,
      sellingPrice: 150,
    });

    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [
        {
          product: product._id,
          quantity: 1,
          unitPrice: 100,
          discountAmount: 100,
        },
        {
          product: secondProduct._id,
          quantity: 1,
          unitPrice: 200,
        },
      ],
      additionalCosts: [{ name: "Transport", amount: 10 }],
      createdBy: user._id,
    });

    expect(purchase.items[0].taxableAmount).toBe(0);
    expect(purchase.items[0].additionalCostAllocated).toBe(0);

    expect(purchase.items[1].taxableAmount).toBe(200);
    expect(purchase.items[1].additionalCostAllocated).toBe(10);
  });

  test("rejects additional costs when all purchase items have zero taxable value", async () => {
    await expect(
      createPurchase({
        supplierId: supplier._id,
        taxType: "not_applicable",
        items: [
          {
            product: product._id,
            quantity: 1,
            unitPrice: 100,
            discountAmount: 100,
          },
        ],
        additionalCosts: [{ name: "Transport", amount: 10 }],
        createdBy: user._id,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
    });

    const purchases = await Purchase.find({ supplier: supplier._id });

    expect(purchases).toHaveLength(0);
  });

  test("blocks purchase cancellation when a posted purchase return exists", async () => {
    const draft = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 1, unitPrice: 100 }],
      createdBy: user._id,
    });

    const purchase = await receivePurchase({
      purchaseId: draft._id,
      performedBy: user._id,
    });

    const purchaseReturn = await createPurchaseReturn({
      purchaseId: purchase._id,
      items: [
        {
          purchaseItemId: purchase.items[0]._id,
          quantity: 0.5,
        },
      ],
      performedBy: user._id,
    });

    expect(purchaseReturn.status).toBe("posted");

    const stockBefore = await Stock.findOne({ product: product._id });
    const supplierBefore = await Party.findById(supplier._id);
    const ledgerCountBefore = await PartyLedger.countDocuments({});

    await expect(
      cancelPurchase({
        purchaseId: purchase._id,
        reason: "Testing posted purchase return safeguard",
        performedBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    const purchaseAfter = await Purchase.findById(purchase._id);
    const stockAfter = await Stock.findOne({ product: product._id });
    const supplierAfter = await Party.findById(supplier._id);

    expect(purchaseAfter.status).toBe("received");
    expect(stockAfter.quantity).toBe(stockBefore.quantity);
    expect(supplierAfter.payableBalance).toBe(supplierBefore.payableBalance);
    expect(await PartyLedger.countDocuments({})).toBe(ledgerCountBefore);
  });

  test("calculates GST on the discounted taxable amount", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "intra_state",
      items: [
        {
          product: product._id,
          quantity: 2,
          unitPrice: 100,
          discountAmount: 20,
          gstRate: 18,
        },
      ],
      createdBy: user._id,
    });

    expect(purchase.items[0].discountAmount).toBe(20);
    expect(purchase.items[0].taxableAmount).toBe(180);

    expect(purchase.items[0].cgstAmount).toBe(16.2);
    expect(purchase.items[0].sgstAmount).toBe(16.2);
    expect(purchase.items[0].igstAmount).toBe(0);

    expect(purchase.subtotal).toBe(200);
    expect(purchase.discountTotal).toBe(20);
    expect(purchase.taxableAmount).toBe(180);

    expect(purchase.taxTotal).toBe(32.4);
    expect(purchase.grandTotal).toBe(212.4);
  });

  test("rejects discount greater than item subtotal", async () => {
    await expect(
      createPurchase({
        supplierId: supplier._id,
        taxType: "intra_state",
        items: [
          {
            product: product._id,
            quantity: 2,
            unitPrice: 100,
            discountAmount: 200.01,
            gstRate: 18,
          },
        ],
        createdBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(await Purchase.countDocuments({})).toBe(0);
  });

  test("accepts supplier-entered GST amount within ₹0.01 tolerance", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "intra_state",
      items: [
        {
          product: product._id,
          quantity: 1,
          unitPrice: 100,
          gstRate: 18,
          cgstAmount: 9.01,
          sgstAmount: 9,
        },
      ],
      createdBy: user._id,
    });

    expect(purchase.items[0].cgstAmount).toBe(9.01);
    expect(purchase.items[0].sgstAmount).toBe(9);
    expect(purchase.taxTotal).toBe(18.01);
    expect(purchase.grandTotal).toBe(118.01);
  });

  test("rejects supplier-entered GST amount exceeding ₹0.01 tolerance", async () => {
    await expect(
      createPurchase({
        supplierId: supplier._id,
        taxType: "intra_state",
        items: [
          {
            product: product._id,
            quantity: 1,
            unitPrice: 100,
            gstRate: 18,
            cgstAmount: 9.02,
            sgstAmount: 9,
          },
        ],
        createdBy: user._id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(await Purchase.countDocuments({})).toBe(0);
  });

  test("allows cancellation when payable differs only below currency precision", async () => {
    const purchase = await createPurchase({
      supplierId: supplier._id,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity: 1, unitPrice: 118 }],
      createdBy: user._id,
    });

    await receivePurchase({
      purchaseId: purchase._id,
      performedBy: user._id,
    });

    // Simulate floating-point residue in the supplier balance.
    await Party.findByIdAndUpdate(supplier._id, {
      payableBalance: 117.999999999,
    });

    const cancelled = await cancelPurchase({
      purchaseId: purchase._id,
      reason: "Currency precision boundary test",
      performedBy: user._id,
    });

    expect(cancelled.status).toBe("cancelled");
    expect((await Party.findById(supplier._id)).payableBalance).toBeCloseTo(
      0,
      2,
    );
    expect((await Stock.findOne({ product: product._id })).quantity).toBe(0);
  });
});
