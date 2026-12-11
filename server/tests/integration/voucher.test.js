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
const Purchase = require("../../src/modules/purchases/models/purchase.model");
const Voucher = require("../../src/modules/vouchers/models/voucher.model");
const PartyLedger = require("../../src/modules/parties/models/partyLedger.model");
const SalesReturn = require("../../src/modules/salesReturns/models/salesReturn.model");
const PurchaseReturn = require("../../src/modules/purchaseReturns/models/purchaseReturn.model");

const {
  createSalesReturn,
} = require("../../src/modules/salesReturns/salesReturn.service");

const {
  createPurchaseReturn,
} = require("../../src/modules/purchaseReturns/purchaseReturn.service");

const {
  createStockMovement,
} = require("../../src/modules/inventory/inventory.service");
const {
  createSale,
  completeSale,
} = require("../../src/modules/sales/sale.service");
const {
  createPurchase,
  receivePurchase,
} = require("../../src/modules/purchases/purchase.service");
const {
  createReceiptVoucher,
  createPaymentVoucher,
  applyAdvanceAdjustment,
  cancelReceiptVoucher,
  cancelPaymentVoucher,
} = require("../../src/modules/vouchers/voucher.service");

describe("Voucher creation and allocation integration tests (Phase 1)", () => {
  let replSet;
  let user;
  let customer;
  let otherCustomer;
  let supplier;
  let otherSupplier;
  let product;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    await mongoose.connect(replSet.getUri());

    await BusinessSettings.create({
      businessName: "Voucher Test Business",
      gstRegistrationType: "unregistered",
    });

    user = await User.create({
      name: "Voucher Admin",
      email: "voucher-test@resolvestock.test",
      password: "hashed-password",
      role: "admin",
    });

    const category = await Category.create({ name: "Voucher Cat" });
    const unit = await Unit.create({ name: "Kilogram", symbol: "kg" });

    customer = await Party.create({
      name: "Voucher Customer",
      type: "customer",
      receivableBalance: 0,
      payableBalance: 0,
    });

    otherCustomer = await Party.create({
      name: "Other Customer",
      type: "customer",
      receivableBalance: 0,
      payableBalance: 0,
    });

    supplier = await Party.create({
      name: "Voucher Supplier",
      type: "supplier",
      receivableBalance: 0,
      payableBalance: 0,
    });

    otherSupplier = await Party.create({
      name: "Other Supplier",
      type: "supplier",
      receivableBalance: 0,
      payableBalance: 0,
    });

    product = await Product.create({
      name: "Tea",
      sku: "TEA-VOUCHER-1",
      category: category._id,
      unit: unit._id,
      purchasePrice: 50,
      sellingPrice: 100,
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
      Purchase.deleteMany({}),
      SalesReturn.deleteMany({}),
      PurchaseReturn.deleteMany({}),
      Voucher.deleteMany({}),
      PartyLedger.deleteMany({}),
    ]);

    await Party.updateMany(
      {
        _id: {
          $in: [
            customer._id,
            otherCustomer._id,
            supplier._id,
            otherSupplier._id,
          ],
        },
      },
      { receivableBalance: 0, payableBalance: 0 },
    );
  });

  const seedCompletedSale = async ({
    targetCustomer = customer,
    quantity = 2,
    unitPrice = 100,
    invoiceDate,
  } = {}) => {
    const existingStock = await Stock.findOne({ product: product._id });
    if (!existingStock) {
      await createStockMovement({
        productId: product._id,
        type: "opening",
        quantity: 100,
        unitCost: 50,
        performedBy: user._id,
      });
    }

    const draft = await createSale({
      customerId: targetCustomer._id,
      invoiceDate,
      items: [{ product: product._id, quantity, unitPrice }],
      createdBy: user._id,
    });
    return completeSale({ saleId: draft._id, performedBy: user._id });
  };

  const seedReceivedPurchase = async ({
    targetSupplier = supplier,
    quantity = 2,
    unitPrice = 100,
    purchaseDate,
  } = {}) => {
    const draft = await createPurchase({
      supplierId: targetSupplier._id,
      purchaseDate,
      taxType: "not_applicable",
      items: [{ product: product._id, quantity, unitPrice }],
      createdBy: user._id,
    });
    return receivePurchase({ purchaseId: draft._id, performedBy: user._id });
  };

  describe("Part 1: Receipt Voucher creation", () => {
    test("against_bill with a single customer sales invoice settles full balance", async () => {
      const sale = await seedCompletedSale({ quantity: 2, unitPrice: 100 });
      expect(sale.grandTotal).toBe(200);

      const voucher = await createReceiptVoucher({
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

      expect(voucher.voucherType).toBe("receipt");
      expect(voucher.status).toBe("posted");
      expect(voucher.amount).toBe(200);
      expect(voucher.unallocatedAmount).toBe(0);
      expect(voucher.allocations).toHaveLength(1);
      expect(voucher.allocations[0].documentId.toString()).toBe(
        sale._id.toString(),
      );
      expect(voucher.allocations[0].allocatedAmount).toBe(200);
      expect(voucher.allocationHistory).toHaveLength(1);
      expect(voucher.allocationHistory[0].action).toBe("allocated");

      const updatedCustomer = await Party.findById(customer._id);
      expect(updatedCustomer.receivableBalance).toBe(0);
      expect(updatedCustomer.payableBalance).toBe(0);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();
      expect(ledgerEntries).toHaveLength(1);
      expect(ledgerEntries[0]).toMatchObject({
        transactionType: "receipt",
        balanceType: "receivable",
        direction: "decrease",
        amount: 200,
        referenceType: "receipt_voucher",
      });
    });

    test("against_bill partial allocation reduces receivable balance proportionally", async () => {
      const sale = await seedCompletedSale({ quantity: 2, unitPrice: 100 });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 120,
        paymentMethod: "upi",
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

      expect(voucher.status).toBe("posted");
      expect(voucher.amount).toBe(120);
      expect(voucher.unallocatedAmount).toBe(0);
      expect((await Party.findById(customer._id)).receivableBalance).toBe(80);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();
      expect(ledgerEntries).toHaveLength(1);
      expect(ledgerEntries[0]).toMatchObject({
        transactionType: "receipt",
        balanceType: "receivable",
        direction: "decrease",
        amount: 120,
      });
    });

    test("against_bill allocates across multiple sales invoices of the same customer", async () => {
      const s1 = await seedCompletedSale({ quantity: 2, unitPrice: 100 });
      const s2 = await seedCompletedSale({ quantity: 3, unitPrice: 100 });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 500,
        paymentMethod: "bank_transfer",
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "sales",
            documentId: s1._id,
            allocatedAmount: 200,
          },
          {
            documentType: "sales",
            documentId: s2._id,
            allocatedAmount: 300,
          },
        ],
        createdBy: user._id,
      });

      expect(voucher.allocations).toHaveLength(2);
      expect(voucher.unallocatedAmount).toBe(0);
      expect((await Party.findById(customer._id)).receivableBalance).toBe(0);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();
      expect(ledgerEntries).toHaveLength(1);
      expect(ledgerEntries[0].amount).toBe(500);
    });

    test("advance receipt records full unallocated amount as customer payable", async () => {
      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 250,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      expect(voucher.status).toBe("posted");
      expect(voucher.amount).toBe(250);
      expect(voucher.allocations).toHaveLength(0);
      expect(voucher.unallocatedAmount).toBe(250);
      expect(voucher.allocationHistory).toHaveLength(0);

      const updatedCustomer = await Party.findById(customer._id);
      expect(updatedCustomer.receivableBalance).toBe(0);
      expect(updatedCustomer.payableBalance).toBe(250);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();
      expect(ledgerEntries).toHaveLength(1);
      expect(ledgerEntries[0]).toMatchObject({
        transactionType: "receipt",
        balanceType: "payable",
        direction: "increase",
        amount: 250,
        referenceType: "receipt_voucher",
      });
    });

    test("on_account receipt allocates oldest-first and keeps excess as unallocated advance", async () => {
      const s1 = await seedCompletedSale({
        quantity: 1,
        unitPrice: 100,
        invoiceDate: new Date("2026-01-01T10:00:00.000Z"),
      });
      const s2 = await seedCompletedSale({
        quantity: 1.5,
        unitPrice: 100,
        invoiceDate: new Date("2026-01-02T10:00:00.000Z"),
      });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 320,
        paymentMethod: "cash",
        allocationMode: "on_account",
        createdBy: user._id,
      });

      expect(voucher.status).toBe("posted");
      expect(voucher.amount).toBe(320);
      expect(voucher.unallocatedAmount).toBe(70);
      expect(voucher.allocations).toHaveLength(2);
      expect(voucher.allocations[0].documentId.toString()).toBe(
        s1._id.toString(),
      );
      expect(voucher.allocations[0].allocatedAmount).toBe(100);
      expect(voucher.allocations[1].documentId.toString()).toBe(
        s2._id.toString(),
      );
      expect(voucher.allocations[1].allocatedAmount).toBe(150);

      const updatedCustomer = await Party.findById(customer._id);
      expect(updatedCustomer.receivableBalance).toBe(0);
      expect(updatedCustomer.payableBalance).toBe(70);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();
      expect(ledgerEntries).toHaveLength(2);
      expect(
        ledgerEntries.some(
          (l) =>
            l.transactionType === "receipt" &&
            l.balanceType === "receivable" &&
            l.direction === "decrease" &&
            l.amount === 250,
        ),
      ).toBe(true);
      expect(
        ledgerEntries.some(
          (l) =>
            l.transactionType === "receipt" &&
            l.balanceType === "payable" &&
            l.direction === "increase" &&
            l.amount === 70,
        ),
      ).toBe(true);
    });
  });

  describe("Part 2: Payment Voucher creation", () => {
    test("against_bill with a single supplier purchase settles full payable balance", async () => {
      const purchase = await seedReceivedPurchase({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 200,
        paymentMethod: "cash",
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "purchase",
            documentId: purchase._id,
            allocatedAmount: 200,
          },
        ],
        createdBy: user._id,
      });

      expect(voucher.voucherType).toBe("payment");
      expect(voucher.status).toBe("posted");
      expect(voucher.amount).toBe(200);
      expect(voucher.unallocatedAmount).toBe(0);
      expect(voucher.allocations).toHaveLength(1);
      expect(voucher.allocations[0].documentId.toString()).toBe(
        purchase._id.toString(),
      );
      expect(voucher.allocations[0].allocatedAmount).toBe(200);
      expect(voucher.allocationHistory).toHaveLength(1);
      expect(voucher.allocationHistory[0].action).toBe("allocated");

      const updatedSupplier = await Party.findById(supplier._id);
      expect(updatedSupplier.payableBalance).toBe(0);
      expect(updatedSupplier.receivableBalance).toBe(0);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();
      expect(ledgerEntries).toHaveLength(1);
      expect(ledgerEntries[0]).toMatchObject({
        transactionType: "payment",
        balanceType: "payable",
        direction: "decrease",
        amount: 200,
        referenceType: "payment_voucher",
      });
    });

    test("against_bill partial allocation reduces supplier payable balance", async () => {
      const purchase = await seedReceivedPurchase({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 120,
        paymentMethod: "bank_transfer",
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "purchase",
            documentId: purchase._id,
            allocatedAmount: 120,
          },
        ],
        createdBy: user._id,
      });

      expect(voucher.unallocatedAmount).toBe(0);
      expect((await Party.findById(supplier._id)).payableBalance).toBe(80);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();
      expect(ledgerEntries).toHaveLength(1);
      expect(ledgerEntries[0]).toMatchObject({
        transactionType: "payment",
        balanceType: "payable",
        direction: "decrease",
        amount: 120,
      });
    });

    test("against_bill allocates across multiple purchase bills of the same supplier", async () => {
      const p1 = await seedReceivedPurchase({ quantity: 2, unitPrice: 100 });
      const p2 = await seedReceivedPurchase({ quantity: 3, unitPrice: 100 });

      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 500,
        paymentMethod: "cash",
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "purchase",
            documentId: p1._id,
            allocatedAmount: 200,
          },
          {
            documentType: "purchase",
            documentId: p2._id,
            allocatedAmount: 300,
          },
        ],
        createdBy: user._id,
      });

      expect(voucher.allocations).toHaveLength(2);
      expect(voucher.unallocatedAmount).toBe(0);
      expect((await Party.findById(supplier._id)).payableBalance).toBe(0);
    });

    test("advance payment records full unallocated amount as supplier receivable", async () => {
      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 250,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      expect(voucher.status).toBe("posted");
      expect(voucher.amount).toBe(250);
      expect(voucher.allocations).toHaveLength(0);
      expect(voucher.unallocatedAmount).toBe(250);
      expect(voucher.allocationHistory).toHaveLength(0);

      const updatedSupplier = await Party.findById(supplier._id);
      expect(updatedSupplier.payableBalance).toBe(0);
      expect(updatedSupplier.receivableBalance).toBe(250);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();
      expect(ledgerEntries).toHaveLength(1);
      expect(ledgerEntries[0]).toMatchObject({
        transactionType: "payment",
        balanceType: "receivable",
        direction: "increase",
        amount: 250,
        referenceType: "payment_voucher",
      });
    });

    test("on_account payment allocates oldest-first and keeps excess as supplier advance", async () => {
      const p1 = await seedReceivedPurchase({
        quantity: 1,
        unitPrice: 100,
        purchaseDate: new Date("2026-01-01T10:00:00.000Z"),
      });
      const p2 = await seedReceivedPurchase({
        quantity: 1.5,
        unitPrice: 100,
        purchaseDate: new Date("2026-01-02T10:00:00.000Z"),
      });

      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 320,
        paymentMethod: "cash",
        allocationMode: "on_account",
        createdBy: user._id,
      });

      expect(voucher.status).toBe("posted");
      expect(voucher.amount).toBe(320);
      expect(voucher.unallocatedAmount).toBe(70);
      expect(voucher.allocations).toHaveLength(2);
      expect(voucher.allocations[0].documentId.toString()).toBe(
        p1._id.toString(),
      );
      expect(voucher.allocations[0].allocatedAmount).toBe(100);
      expect(voucher.allocations[1].documentId.toString()).toBe(
        p2._id.toString(),
      );
      expect(voucher.allocations[1].allocatedAmount).toBe(150);

      const updatedSupplier = await Party.findById(supplier._id);
      expect(updatedSupplier.payableBalance).toBe(0);
      expect(updatedSupplier.receivableBalance).toBe(70);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();
      expect(ledgerEntries).toHaveLength(2);
      expect(
        ledgerEntries.some(
          (l) =>
            l.transactionType === "payment" &&
            l.balanceType === "payable" &&
            l.direction === "decrease" &&
            l.amount === 250,
        ),
      ).toBe(true);
      expect(
        ledgerEntries.some(
          (l) =>
            l.transactionType === "payment" &&
            l.balanceType === "receivable" &&
            l.direction === "increase" &&
            l.amount === 70,
        ),
      ).toBe(true);
    });
  });

  describe("Part 3: Allocation validation", () => {
    test("rejects over-allocation against a sales invoice and rolls back cleanly", async () => {
      const sale = await seedCompletedSale({ quantity: 2, unitPrice: 100 });
      const ledgerCountBefore = await PartyLedger.countDocuments({});

      await expect(
        createReceiptVoucher({
          partyId: customer._id,
          amount: 250,
          paymentMethod: "cash",
          allocationMode: "against_bill",
          allocations: [
            {
              documentType: "sales",
              documentId: sale._id,
              allocatedAmount: 250,
            },
          ],
          createdBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      expect(await Voucher.countDocuments({})).toBe(0);
      expect((await Party.findById(customer._id)).receivableBalance).toBe(200);
      expect(await PartyLedger.countDocuments({})).toBe(ledgerCountBefore);
    });

    test("rejects duplicate invoice allocation in one request", async () => {
      const sale = await seedCompletedSale({ quantity: 2, unitPrice: 100 });
      const ledgerCountBefore = await PartyLedger.countDocuments({});

      await expect(
        createReceiptVoucher({
          partyId: customer._id,
          amount: 200,
          paymentMethod: "cash",
          allocationMode: "against_bill",
          allocations: [
            {
              documentType: "sales",
              documentId: sale._id,
              allocatedAmount: 100,
            },
            {
              documentType: "sales",
              documentId: sale._id,
              allocatedAmount: 100,
            },
          ],
          createdBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      expect(await Voucher.countDocuments({})).toBe(0);
      expect((await Party.findById(customer._id)).receivableBalance).toBe(200);
      expect(await PartyLedger.countDocuments({})).toBe(ledgerCountBefore);
    });

    test("rejects allocation to an invoice belonging to another party", async () => {
      const otherSale = await seedCompletedSale({
        targetCustomer: otherCustomer,
        quantity: 2,
        unitPrice: 100,
      });
      const ledgerCountBefore = await PartyLedger.countDocuments({});

      await expect(
        createReceiptVoucher({
          partyId: customer._id,
          amount: 200,
          paymentMethod: "cash",
          allocationMode: "against_bill",
          allocations: [
            {
              documentType: "sales",
              documentId: otherSale._id,
              allocatedAmount: 200,
            },
          ],
          createdBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      expect(await Voucher.countDocuments({})).toBe(0);
      expect((await Party.findById(otherCustomer._id)).receivableBalance).toBe(
        200,
      );
      expect((await Party.findById(customer._id)).receivableBalance).toBe(0);
      expect(await PartyLedger.countDocuments({})).toBe(ledgerCountBefore);
    });

    test("rejects invalid party type for receipt and payment vouchers", async () => {
      await expect(
        createReceiptVoucher({
          partyId: supplier._id,
          amount: 100,
          paymentMethod: "cash",
          allocationMode: "advance",
          createdBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 404 });

      await expect(
        createPaymentVoucher({
          partyId: customer._id,
          amount: 100,
          paymentMethod: "cash",
          allocationMode: "advance",
          createdBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 404 });

      expect(await Voucher.countDocuments({})).toBe(0);
      expect(await PartyLedger.countDocuments({})).toBe(0);
    });

    test("rejects non-existent invoice and purchase references", async () => {
      const fakeId = new mongoose.Types.ObjectId();

      await expect(
        createReceiptVoucher({
          partyId: customer._id,
          amount: 100,
          paymentMethod: "cash",
          allocationMode: "against_bill",
          allocations: [
            {
              documentType: "sales",
              documentId: fakeId,
              allocatedAmount: 100,
            },
          ],
          createdBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      await expect(
        createPaymentVoucher({
          partyId: supplier._id,
          amount: 100,
          paymentMethod: "cash",
          allocationMode: "against_bill",
          allocations: [
            {
              documentType: "purchase",
              documentId: fakeId,
              allocatedAmount: 100,
            },
          ],
          createdBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      expect(await Voucher.countDocuments({})).toBe(0);
      expect(await PartyLedger.countDocuments({})).toBe(0);
    });

    test("rejects allocations whose total does not match the voucher amount", async () => {
      const sale = await seedCompletedSale({ quantity: 2, unitPrice: 100 });
      const ledgerCountBefore = await PartyLedger.countDocuments({});

      await expect(
        createReceiptVoucher({
          partyId: customer._id,
          amount: 200,
          paymentMethod: "cash",
          allocationMode: "against_bill",
          allocations: [
            {
              documentType: "sales",
              documentId: sale._id,
              allocatedAmount: 150,
            },
          ],
          createdBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      expect(await Voucher.countDocuments({})).toBe(0);
      expect((await Party.findById(customer._id)).receivableBalance).toBe(200);
      expect(await PartyLedger.countDocuments({})).toBe(ledgerCountBefore);
    });
  });

  describe("Part 4: Advance adjustment", () => {
    test("applies a customer receipt advance partially against a sales invoice", async () => {
      const sale = await seedCompletedSale({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 250,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const updatedVoucher = await applyAdvanceAdjustment({
        voucherId: voucher._id,
        documentId: sale._id,
        amount: 150,
        performedBy: user._id,
      });

      expect(updatedVoucher.unallocatedAmount).toBe(100);
      expect(updatedVoucher.allocations).toHaveLength(1);

      expect(updatedVoucher.allocations[0]).toMatchObject({
        documentType: "sales",
        documentNumber: sale.invoiceNumber,
        allocatedAmount: 150,
      });

      expect(updatedVoucher.allocationHistory).toHaveLength(1);
      expect(updatedVoucher.allocationHistory[0]).toMatchObject({
        action: "allocated",
        documentType: "sales",
        amount: 150,
      });

      const updatedCustomer = await Party.findById(customer._id);

      expect(updatedCustomer.receivableBalance).toBe(50);
      expect(updatedCustomer.payableBalance).toBe(100);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();

      expect(ledgerEntries).toHaveLength(3);

      expect(
        ledgerEntries.some(
          (entry) =>
            entry.transactionType === "adjustment" &&
            entry.balanceType === "payable" &&
            entry.direction === "decrease" &&
            entry.amount === 150,
        ),
      ).toBe(true);

      expect(
        ledgerEntries.some(
          (entry) =>
            entry.transactionType === "adjustment" &&
            entry.balanceType === "receivable" &&
            entry.direction === "decrease" &&
            entry.amount === 150,
        ),
      ).toBe(true);
    });

    test("applies a supplier payment advance partially against a purchase bill", async () => {
      const purchase = await seedReceivedPurchase({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 250,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const updatedVoucher = await applyAdvanceAdjustment({
        voucherId: voucher._id,
        documentId: purchase._id,
        amount: 150,
        performedBy: user._id,
      });

      expect(updatedVoucher.unallocatedAmount).toBe(100);
      expect(updatedVoucher.allocations).toHaveLength(1);

      expect(updatedVoucher.allocations[0]).toMatchObject({
        documentType: "purchase",
        documentNumber: purchase.purchaseNumber,
        allocatedAmount: 150,
      });

      expect(updatedVoucher.allocationHistory).toHaveLength(1);
      expect(updatedVoucher.allocationHistory[0]).toMatchObject({
        action: "allocated",
        documentType: "purchase",
        amount: 150,
      });

      const updatedSupplier = await Party.findById(supplier._id);

      expect(updatedSupplier.payableBalance).toBe(50);
      expect(updatedSupplier.receivableBalance).toBe(100);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();

      expect(ledgerEntries).toHaveLength(3);

      expect(
        ledgerEntries.some(
          (entry) =>
            entry.transactionType === "adjustment" &&
            entry.balanceType === "receivable" &&
            entry.direction === "decrease" &&
            entry.amount === 150,
        ),
      ).toBe(true);

      expect(
        ledgerEntries.some(
          (entry) =>
            entry.transactionType === "adjustment" &&
            entry.balanceType === "payable" &&
            entry.direction === "decrease" &&
            entry.amount === 150,
        ),
      ).toBe(true);
    });

    test("repeatedly adjusts the same invoice by increasing its existing allocation", async () => {
      const sale = await seedCompletedSale({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 250,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      await applyAdvanceAdjustment({
        voucherId: voucher._id,
        documentId: sale._id,
        amount: 100,
        performedBy: user._id,
      });

      const updatedVoucher = await applyAdvanceAdjustment({
        voucherId: voucher._id,
        documentId: sale._id,
        amount: 100,
        performedBy: user._id,
      });

      expect(updatedVoucher.unallocatedAmount).toBe(50);
      expect(updatedVoucher.allocations).toHaveLength(1);

      expect(updatedVoucher.allocations[0].allocatedAmount).toBe(200);

      expect(updatedVoucher.allocationHistory).toHaveLength(2);

      const updatedCustomer = await Party.findById(customer._id);

      expect(updatedCustomer.receivableBalance).toBe(0);
      expect(updatedCustomer.payableBalance).toBe(50);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();

      expect(ledgerEntries).toHaveLength(5);

      expect(
        ledgerEntries.filter((entry) => entry.transactionType === "adjustment"),
      ).toHaveLength(4);
    });
  });

  describe("Part 5: Advance adjustment validation", () => {
    test("rejects adjustment exceeding available customer advance without changing records", async () => {
      const sale = await seedCompletedSale({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 100,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const ledgerCountBefore = await PartyLedger.countDocuments({});

      await expect(
        applyAdvanceAdjustment({
          voucherId: voucher._id,
          documentId: sale._id,
          amount: 150,
          performedBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      const unchangedVoucher = await Voucher.findById(voucher._id);
      const unchangedCustomer = await Party.findById(customer._id);

      expect(unchangedVoucher.unallocatedAmount).toBe(100);
      expect(unchangedVoucher.allocations).toHaveLength(0);
      expect(unchangedVoucher.allocationHistory).toHaveLength(0);

      expect(unchangedCustomer.receivableBalance).toBe(200);
      expect(unchangedCustomer.payableBalance).toBe(100);

      expect(await PartyLedger.countDocuments({})).toBe(ledgerCountBefore);
    });

    test("rejects adjustment exceeding sales invoice outstanding balance without changing records", async () => {
      const sale = await seedCompletedSale({
        quantity: 1,
        unitPrice: 100,
      });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 150,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const ledgerCountBefore = await PartyLedger.countDocuments({});

      await expect(
        applyAdvanceAdjustment({
          voucherId: voucher._id,
          documentId: sale._id,
          amount: 150,
          performedBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      const unchangedVoucher = await Voucher.findById(voucher._id);
      const unchangedCustomer = await Party.findById(customer._id);

      expect(unchangedVoucher.unallocatedAmount).toBe(150);
      expect(unchangedVoucher.allocations).toHaveLength(0);

      expect(unchangedCustomer.receivableBalance).toBe(100);
      expect(unchangedCustomer.payableBalance).toBe(150);

      expect(await PartyLedger.countDocuments({})).toBe(ledgerCountBefore);
    });

    test("rejects adjustment exceeding purchase outstanding balance without changing records", async () => {
      const purchase = await seedReceivedPurchase({
        quantity: 1,
        unitPrice: 100,
      });

      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 150,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const ledgerCountBefore = await PartyLedger.countDocuments({});

      await expect(
        applyAdvanceAdjustment({
          voucherId: voucher._id,
          documentId: purchase._id,
          amount: 150,
          performedBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      const unchangedVoucher = await Voucher.findById(voucher._id);
      const unchangedSupplier = await Party.findById(supplier._id);

      expect(unchangedVoucher.unallocatedAmount).toBe(150);
      expect(unchangedVoucher.allocations).toHaveLength(0);

      expect(unchangedSupplier.payableBalance).toBe(100);
      expect(unchangedSupplier.receivableBalance).toBe(150);

      expect(await PartyLedger.countDocuments({})).toBe(ledgerCountBefore);
    });

    test("rejects adjustment against another customer's invoice", async () => {
      const otherSale = await seedCompletedSale({
        targetCustomer: otherCustomer,
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 250,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const ledgerCountBefore = await PartyLedger.countDocuments({});

      await expect(
        applyAdvanceAdjustment({
          voucherId: voucher._id,
          documentId: otherSale._id,
          amount: 100,
          performedBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 404 });

      const unchangedVoucher = await Voucher.findById(voucher._id);

      expect(unchangedVoucher.unallocatedAmount).toBe(250);
      expect(unchangedVoucher.allocations).toHaveLength(0);

      expect((await Party.findById(customer._id)).payableBalance).toBe(250);
      expect((await Party.findById(otherCustomer._id)).receivableBalance).toBe(
        200,
      );

      expect(await PartyLedger.countDocuments({})).toBe(ledgerCountBefore);
    });

    test("rejects adjustment against a non-existent invoice", async () => {
      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 100,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const fakeDocumentId = new mongoose.Types.ObjectId();
      const ledgerCountBefore = await PartyLedger.countDocuments({});

      await expect(
        applyAdvanceAdjustment({
          voucherId: voucher._id,
          documentId: fakeDocumentId,
          amount: 50,
          performedBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 404 });

      const unchangedVoucher = await Voucher.findById(voucher._id);

      expect(unchangedVoucher.unallocatedAmount).toBe(100);
      expect(unchangedVoucher.allocations).toHaveLength(0);

      expect((await Party.findById(customer._id)).payableBalance).toBe(100);
      expect(await PartyLedger.countDocuments({})).toBe(ledgerCountBefore);
    });

    test("rejects advance adjustment on an against_bill voucher", async () => {
      const sale = await seedCompletedSale({
        quantity: 2,
        unitPrice: 100,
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

      const ledgerCountBefore = await PartyLedger.countDocuments({});

      await expect(
        applyAdvanceAdjustment({
          voucherId: voucher._id,
          documentId: sale._id,
          amount: 50,
          performedBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      const unchangedVoucher = await Voucher.findById(voucher._id);

      expect(unchangedVoucher.unallocatedAmount).toBe(0);
      expect(unchangedVoucher.allocations).toHaveLength(1);
      expect(unchangedVoucher.allocations[0].allocatedAmount).toBe(100);

      expect((await Party.findById(customer._id)).receivableBalance).toBe(100);
      expect((await Party.findById(customer._id)).payableBalance).toBe(0);

      expect(await PartyLedger.countDocuments({})).toBe(ledgerCountBefore);
    });

    test("rejects adjustment against a non-existent voucher", async () => {
      const sale = await seedCompletedSale({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 100,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const fakeVoucherId = new mongoose.Types.ObjectId();
      const ledgerCountBefore = await PartyLedger.countDocuments({});

      await expect(
        applyAdvanceAdjustment({
          voucherId: fakeVoucherId,
          documentId: sale._id,
          amount: 50,
          performedBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 404 });

      const unchangedVoucher = await Voucher.findById(voucher._id);

      expect(unchangedVoucher.unallocatedAmount).toBe(100);
      expect(unchangedVoucher.allocations).toHaveLength(0);

      expect((await Party.findById(customer._id)).receivableBalance).toBe(200);
      expect((await Party.findById(customer._id)).payableBalance).toBe(100);

      expect(await PartyLedger.countDocuments({})).toBe(ledgerCountBefore);
    });
  });

  describe("Part 6: Voucher cancellation", () => {
    test("cancels a receipt voucher and restores customer receivable", async () => {
      const sale = await seedCompletedSale({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createReceiptVoucher({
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

      const cancelledVoucher = await cancelReceiptVoucher({
        voucherId: voucher._id,
        reason: "Integration test cancellation",
        cancelledBy: user._id,
      });

      expect(cancelledVoucher.status).toBe("cancelled");

      expect(cancelledVoucher.allocationHistory).toHaveLength(2);
      expect(cancelledVoucher.allocationHistory[1]).toMatchObject({
        action: "reversed",
        documentType: "sales",
        documentNumber: sale.invoiceNumber,
        amount: 120,
        performedBy: user._id,
      });
      expect(cancelledVoucher.allocationHistory[1].documentId.toString()).toBe(
        sale._id.toString(),
      );

      expect(cancelledVoucher.cancellationReason).toBe(
        "Integration test cancellation",
      );

      const updatedCustomer = await Party.findById(customer._id);

      expect(updatedCustomer.receivableBalance).toBe(200);
      expect(updatedCustomer.payableBalance).toBe(0);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();

      expect(ledgerEntries).toHaveLength(2);
      expect(
        ledgerEntries.some(
          (entry) =>
            entry.balanceType === "receivable" &&
            entry.direction === "decrease" &&
            entry.amount === 120,
        ),
      ).toBe(true);
      expect(
        ledgerEntries.some(
          (entry) =>
            entry.balanceType === "receivable" &&
            entry.direction === "increase" &&
            entry.amount === 120,
        ),
      ).toBe(true);
    });

    test("cancels a payment voucher and restores supplier payable", async () => {
      const purchase = await seedReceivedPurchase({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 120,
        paymentMethod: "cash",
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "purchase",
            documentId: purchase._id,
            allocatedAmount: 120,
          },
        ],
        createdBy: user._id,
      });

      expect((await Party.findById(supplier._id)).payableBalance).toBe(80);

      const cancelledVoucher = await cancelPaymentVoucher({
        voucherId: voucher._id,
        reason: "Integration test cancellation",
        cancelledBy: user._id,
      });

      expect(cancelledVoucher.status).toBe("cancelled");

      const updatedSupplier = await Party.findById(supplier._id);

      expect(updatedSupplier.payableBalance).toBe(200);
      expect(updatedSupplier.receivableBalance).toBe(0);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();

      expect(ledgerEntries).toHaveLength(2);
      expect(
        ledgerEntries.some(
          (entry) =>
            entry.balanceType === "payable" &&
            entry.direction === "decrease" &&
            entry.amount === 120,
        ),
      ).toBe(true);
      expect(
        ledgerEntries.some(
          (entry) =>
            entry.balanceType === "payable" &&
            entry.direction === "increase" &&
            entry.amount === 120,
        ),
      ).toBe(true);

      expect(cancelledVoucher.allocationHistory).toHaveLength(2);
      expect(cancelledVoucher.allocationHistory[1]).toMatchObject({
        action: "reversed",
        documentType: "purchase",
        documentNumber: purchase.purchaseNumber,
        amount: 120,
        performedBy: user._id,
      });
      expect(cancelledVoucher.allocationHistory[1].documentId.toString()).toBe(
        purchase._id.toString(),
      );
    });

    test("cancels an unused customer advance", async () => {
      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 250,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      expect((await Party.findById(customer._id)).payableBalance).toBe(250);

      const cancelledVoucher = await cancelReceiptVoucher({
        voucherId: voucher._id,
        reason: "Unused advance cancellation",
        cancelledBy: user._id,
      });

      expect(cancelledVoucher.status).toBe("cancelled");

      const updatedCustomer = await Party.findById(customer._id);

      expect(updatedCustomer.payableBalance).toBe(0);
      expect(updatedCustomer.receivableBalance).toBe(0);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();

      expect(ledgerEntries).toHaveLength(2);
    });

    test("cancels an unused supplier advance", async () => {
      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 250,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      expect((await Party.findById(supplier._id)).receivableBalance).toBe(250);

      const cancelledVoucher = await cancelPaymentVoucher({
        voucherId: voucher._id,
        reason: "Unused advance cancellation",
        cancelledBy: user._id,
      });

      expect(cancelledVoucher.status).toBe("cancelled");

      const updatedSupplier = await Party.findById(supplier._id);

      expect(updatedSupplier.receivableBalance).toBe(0);
      expect(updatedSupplier.payableBalance).toBe(0);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();

      expect(ledgerEntries).toHaveLength(2);
    });

    test("cancels a partially adjusted customer advance and reverses both sides", async () => {
      const sale = await seedCompletedSale({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 250,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      await applyAdvanceAdjustment({
        voucherId: voucher._id,
        documentId: sale._id,
        amount: 120,
        performedBy: user._id,
      });

      const beforeCancellation = await Party.findById(customer._id);

      expect(beforeCancellation.receivableBalance).toBe(80);
      expect(beforeCancellation.payableBalance).toBe(130);

      const cancelledVoucher = await cancelReceiptVoucher({
        voucherId: voucher._id,
        reason: "Partially adjusted advance cancellation",
        cancelledBy: user._id,
      });

      expect(cancelledVoucher.status).toBe("cancelled");

      const updatedCustomer = await Party.findById(customer._id);

      expect(updatedCustomer.receivableBalance).toBe(200);
      expect(updatedCustomer.payableBalance).toBe(0);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();

      expect(ledgerEntries).toHaveLength(5);

      expect(cancelledVoucher.allocationHistory).toHaveLength(2);

      expect(cancelledVoucher.allocationHistory[1]).toMatchObject({
        action: "reversed",
        documentType: "sales",
        documentNumber: sale.invoiceNumber,
        amount: 120,
        performedBy: user._id,
      });

      expect(cancelledVoucher.allocationHistory[1].documentId.toString()).toBe(
        sale._id.toString(),
      );
    });

    test("cancels a partially adjusted supplier advance and reverses both sides", async () => {
      const purchase = await seedReceivedPurchase({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 250,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      await applyAdvanceAdjustment({
        voucherId: voucher._id,
        documentId: purchase._id,
        amount: 120,
        performedBy: user._id,
      });

      const beforeCancellation = await Party.findById(supplier._id);

      expect(beforeCancellation.payableBalance).toBe(80);
      expect(beforeCancellation.receivableBalance).toBe(130);

      const cancelledVoucher = await cancelPaymentVoucher({
        voucherId: voucher._id,
        reason: "Partially adjusted advance cancellation",
        cancelledBy: user._id,
      });

      expect(cancelledVoucher.status).toBe("cancelled");

      const updatedSupplier = await Party.findById(supplier._id);

      expect(updatedSupplier.payableBalance).toBe(200);
      expect(updatedSupplier.receivableBalance).toBe(0);

      const ledgerEntries = await PartyLedger.find({
        referenceId: voucher._id,
      }).lean();

      expect(cancelledVoucher.allocationHistory).toHaveLength(2);

      expect(cancelledVoucher.allocationHistory[1]).toMatchObject({
        action: "reversed",
        documentType: "purchase",
        documentNumber: purchase.purchaseNumber,
        amount: 120,
        performedBy: user._id,
      });

      expect(cancelledVoucher.allocationHistory[1].documentId.toString()).toBe(
        purchase._id.toString(),
      );

      expect(ledgerEntries).toHaveLength(5);
    });
  });

  describe("Part 7: Cancellation validation and safety", () => {
    test("rejects duplicate Receipt Voucher cancellation", async () => {
      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 100,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      await cancelReceiptVoucher({
        voucherId: voucher._id,
        reason: "First cancellation",
        cancelledBy: user._id,
      });

      const ledgerCountBefore = await PartyLedger.countDocuments({
        party: customer._id,
      });

      await expect(
        cancelReceiptVoucher({
          voucherId: voucher._id,
          reason: "Duplicate cancellation",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect((await Voucher.findById(voucher._id)).status).toBe("cancelled");
      expect((await Party.findById(customer._id)).payableBalance).toBe(0);

      expect(await PartyLedger.countDocuments({ party: customer._id })).toBe(
        ledgerCountBefore,
      );
    });

    test("rejects duplicate Payment Voucher cancellation", async () => {
      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 100,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      await cancelPaymentVoucher({
        voucherId: voucher._id,
        reason: "First cancellation",
        cancelledBy: user._id,
      });

      const ledgerCountBefore = await PartyLedger.countDocuments({
        party: supplier._id,
      });

      await expect(
        cancelPaymentVoucher({
          voucherId: voucher._id,
          reason: "Duplicate cancellation",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect((await Voucher.findById(voucher._id)).status).toBe("cancelled");
      expect((await Party.findById(supplier._id)).receivableBalance).toBe(0);

      expect(await PartyLedger.countDocuments({ party: supplier._id })).toBe(
        ledgerCountBefore,
      );
    });

    test("rejects cancellation through the wrong voucher type operation", async () => {
      const receiptVoucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 100,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const paymentVoucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 100,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      await expect(
        cancelPaymentVoucher({
          voucherId: receiptVoucher._id,
          reason: "Wrong operation",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      await expect(
        cancelReceiptVoucher({
          voucherId: paymentVoucher._id,
          reason: "Wrong operation",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      expect((await Voucher.findById(receiptVoucher._id)).status).toBe(
        "posted",
      );
      expect((await Voucher.findById(paymentVoucher._id)).status).toBe(
        "posted",
      );

      expect((await Party.findById(customer._id)).payableBalance).toBe(100);
      expect((await Party.findById(supplier._id)).receivableBalance).toBe(100);
    });

    test("rejects cancellation of a non-existent voucher", async () => {
      const fakeVoucherId = new mongoose.Types.ObjectId();
      const ledgerCountBefore = await PartyLedger.countDocuments({});

      await expect(
        cancelReceiptVoucher({
          voucherId: fakeVoucherId,
          reason: "Non-existent voucher",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 404 });

      await expect(
        cancelPaymentVoucher({
          voucherId: fakeVoucherId,
          reason: "Non-existent voucher",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 404 });

      expect(await Voucher.countDocuments({})).toBe(0);
      expect(await PartyLedger.countDocuments({})).toBe(ledgerCountBefore);
    });

    test("blocks Receipt Voucher cancellation when its invoice has a posted Sales Return", async () => {
      const sale = await seedCompletedSale({
        quantity: 2,
        unitPrice: 100,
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

      const salesReturn = await createSalesReturn({
        saleId: sale._id,
        items: [
          {
            saleItemId: sale.items[0]._id,
            quantity: 1,
          },
        ],
        createdBy: user._id,
      });

      expect(salesReturn.status).toBe("posted");

      const customerBefore = await Party.findById(customer._id);
      const ledgerCountBefore = await PartyLedger.countDocuments({
        party: customer._id,
      });

      await expect(
        cancelReceiptVoucher({
          voucherId: voucher._id,
          reason: "Blocked by posted Sales Return",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect((await Voucher.findById(voucher._id)).status).toBe("posted");
      expect((await SalesReturn.findById(salesReturn._id)).status).toBe(
        "posted",
      );

      const customerAfter = await Party.findById(customer._id);

      expect(customerAfter.receivableBalance).toBe(
        customerBefore.receivableBalance,
      );
      expect(customerAfter.payableBalance).toBe(customerBefore.payableBalance);

      expect(await PartyLedger.countDocuments({ party: customer._id })).toBe(
        ledgerCountBefore,
      );
    });

    test("blocks Payment Voucher cancellation when its purchase has a posted Purchase Return", async () => {
      const purchase = await seedReceivedPurchase({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 100,
        paymentMethod: "cash",
        allocationMode: "against_bill",
        allocations: [
          {
            documentType: "purchase",
            documentId: purchase._id,
            allocatedAmount: 100,
          },
        ],
        createdBy: user._id,
      });

      const purchaseReturn = await createPurchaseReturn({
        purchaseId: purchase._id,
        items: [
          {
            purchaseItemId: purchase.items[0]._id,
            quantity: 1,
          },
        ],
        performedBy: user._id,
      });

      expect(purchaseReturn.status).toBe("posted");

      const supplierBefore = await Party.findById(supplier._id);
      const ledgerCountBefore = await PartyLedger.countDocuments({
        party: supplier._id,
      });

      await expect(
        cancelPaymentVoucher({
          voucherId: voucher._id,
          reason: "Blocked by posted Purchase Return",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect((await Voucher.findById(voucher._id)).status).toBe("posted");
      expect((await PurchaseReturn.findById(purchaseReturn._id)).status).toBe(
        "posted",
      );

      const supplierAfter = await Party.findById(supplier._id);

      expect(supplierAfter.payableBalance).toBe(supplierBefore.payableBalance);
      expect(supplierAfter.receivableBalance).toBe(
        supplierBefore.receivableBalance,
      );

      expect(await PartyLedger.countDocuments({ party: supplier._id })).toBe(
        ledgerCountBefore,
      );
    });

    test("rejects Receipt Voucher cancellation when customer advance balance is insufficient", async () => {
      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 100,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      await Party.findByIdAndUpdate(customer._id, {
        payableBalance: 50,
      });

      const ledgerCountBefore = await PartyLedger.countDocuments({
        party: customer._id,
      });

      await expect(
        cancelReceiptVoucher({
          voucherId: voucher._id,
          reason: "Customer advance already consumed",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect((await Voucher.findById(voucher._id)).status).toBe("posted");

      const unchangedCustomer = await Party.findById(customer._id);

      expect(unchangedCustomer.receivableBalance).toBe(0);
      expect(unchangedCustomer.payableBalance).toBe(50);

      expect(await PartyLedger.countDocuments({ party: customer._id })).toBe(
        ledgerCountBefore,
      );
    });

    test("rejects Payment Voucher cancellation when supplier advance balance is insufficient", async () => {
      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 100,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      await Party.findByIdAndUpdate(supplier._id, {
        receivableBalance: 50,
      });

      const ledgerCountBefore = await PartyLedger.countDocuments({
        party: supplier._id,
      });

      await expect(
        cancelPaymentVoucher({
          voucherId: voucher._id,
          reason: "Supplier advance already consumed",
          cancelledBy: user._id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      expect((await Voucher.findById(voucher._id)).status).toBe("posted");

      const unchangedSupplier = await Party.findById(supplier._id);

      expect(unchangedSupplier.payableBalance).toBe(0);
      expect(unchangedSupplier.receivableBalance).toBe(50);

      expect(await PartyLedger.countDocuments({ party: supplier._id })).toBe(
        ledgerCountBefore,
      );
    });
  });

  describe("Part 8: Concurrent voucher operations", () => {
    test("concurrent Receipt Voucher cancellation allows only one winner", async () => {
      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 100,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const results = await Promise.allSettled([
        cancelReceiptVoucher({
          voucherId: voucher._id,
          reason: "Concurrent cancellation A",
          cancelledBy: user._id,
        }),
        cancelReceiptVoucher({
          voucherId: voucher._id,
          reason: "Concurrent cancellation B",
          cancelledBy: user._id,
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toMatchObject({ statusCode: 409 });

      expect((await Voucher.findById(voucher._id)).status).toBe("cancelled");

      const updatedCustomer = await Party.findById(customer._id);

      expect(updatedCustomer.payableBalance).toBe(0);
      expect(updatedCustomer.receivableBalance).toBe(0);

      expect(
        await PartyLedger.countDocuments({ referenceId: voucher._id }),
      ).toBe(2);
    });

    test("concurrent Payment Voucher cancellation allows only one winner", async () => {
      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 100,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const results = await Promise.allSettled([
        cancelPaymentVoucher({
          voucherId: voucher._id,
          reason: "Concurrent cancellation A",
          cancelledBy: user._id,
        }),
        cancelPaymentVoucher({
          voucherId: voucher._id,
          reason: "Concurrent cancellation B",
          cancelledBy: user._id,
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toMatchObject({ statusCode: 409 });

      expect((await Voucher.findById(voucher._id)).status).toBe("cancelled");

      const updatedSupplier = await Party.findById(supplier._id);

      expect(updatedSupplier.receivableBalance).toBe(0);
      expect(updatedSupplier.payableBalance).toBe(0);

      expect(
        await PartyLedger.countDocuments({ referenceId: voucher._id }),
      ).toBe(2);
    });

    test("concurrent customer advance adjustments cannot over-allocate the voucher", async () => {
      const sale = await seedCompletedSale({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 150,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const results = await Promise.allSettled([
        applyAdvanceAdjustment({
          voucherId: voucher._id,
          documentId: sale._id,
          amount: 100,
          performedBy: user._id,
        }),
        applyAdvanceAdjustment({
          voucherId: voucher._id,
          documentId: sale._id,
          amount: 100,
          performedBy: user._id,
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toMatchObject({ statusCode: 400 });

      const updatedVoucher = await Voucher.findById(voucher._id);

      expect(updatedVoucher.unallocatedAmount).toBe(50);
      expect(updatedVoucher.allocations).toHaveLength(1);
      expect(updatedVoucher.allocations[0].allocatedAmount).toBe(100);
      expect(updatedVoucher.allocationHistory).toHaveLength(1);

      const updatedCustomer = await Party.findById(customer._id);

      expect(updatedCustomer.receivableBalance).toBe(100);
      expect(updatedCustomer.payableBalance).toBe(50);

      expect(
        await PartyLedger.countDocuments({ referenceId: voucher._id }),
      ).toBe(3);
    });

    test("concurrent supplier advance adjustments cannot over-allocate the voucher", async () => {
      const purchase = await seedReceivedPurchase({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 150,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const results = await Promise.allSettled([
        applyAdvanceAdjustment({
          voucherId: voucher._id,
          documentId: purchase._id,
          amount: 100,
          performedBy: user._id,
        }),
        applyAdvanceAdjustment({
          voucherId: voucher._id,
          documentId: purchase._id,
          amount: 100,
          performedBy: user._id,
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toMatchObject({ statusCode: 400 });

      const updatedVoucher = await Voucher.findById(voucher._id);

      expect(updatedVoucher.unallocatedAmount).toBe(50);
      expect(updatedVoucher.allocations).toHaveLength(1);
      expect(updatedVoucher.allocations[0].allocatedAmount).toBe(100);
      expect(updatedVoucher.allocationHistory).toHaveLength(1);

      const updatedSupplier = await Party.findById(supplier._id);

      expect(updatedSupplier.payableBalance).toBe(100);
      expect(updatedSupplier.receivableBalance).toBe(50);

      expect(
        await PartyLedger.countDocuments({ referenceId: voucher._id }),
      ).toBe(3);
    });
  });

  describe("Part 9: Transaction rollback", () => {
    test("rolls back customer advance adjustment when PartyLedger creation fails", async () => {
      const sale = await seedCompletedSale({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 250,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      const ledgerCountBefore = await PartyLedger.countDocuments({
        referenceId: voucher._id,
      });

      const ledgerCreateSpy = jest
        .spyOn(PartyLedger, "create")
        .mockRejectedValueOnce(
          new Error("Simulated PartyLedger write failure"),
        );

      try {
        await expect(
          applyAdvanceAdjustment({
            voucherId: voucher._id,
            documentId: sale._id,
            amount: 150,
            performedBy: user._id,
          }),
        ).rejects.toThrow("Simulated PartyLedger write failure");
      } finally {
        ledgerCreateSpy.mockRestore();
      }

      const unchangedVoucher = await Voucher.findById(voucher._id);
      const unchangedCustomer = await Party.findById(customer._id);

      expect(unchangedVoucher.status).toBe("posted");
      expect(unchangedVoucher.unallocatedAmount).toBe(250);
      expect(unchangedVoucher.allocations).toHaveLength(0);
      expect(unchangedVoucher.allocationHistory).toHaveLength(0);

      expect(unchangedCustomer.receivableBalance).toBe(200);
      expect(unchangedCustomer.payableBalance).toBe(250);

      expect(
        await PartyLedger.countDocuments({ referenceId: voucher._id }),
      ).toBe(ledgerCountBefore);
    });

    test("rolls back Receipt Voucher cancellation when the second ledger write fails", async () => {
      const sale = await seedCompletedSale({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createReceiptVoucher({
        partyId: customer._id,
        amount: 250,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      await applyAdvanceAdjustment({
        voucherId: voucher._id,
        documentId: sale._id,
        amount: 150,
        performedBy: user._id,
      });

      const customerBefore = await Party.findById(customer._id);

      const ledgerCountBefore = await PartyLedger.countDocuments({
        referenceId: voucher._id,
      });

      // First ledger write succeeds. Second ledger write fails.
      const originalCreate = PartyLedger.create.bind(PartyLedger);

      const ledgerCreateSpy = jest.spyOn(PartyLedger, "create");

      ledgerCreateSpy
        .mockImplementationOnce((...args) => originalCreate(...args))
        .mockRejectedValueOnce(
          new Error("Simulated second ledger write failure"),
        );

      try {
        await expect(
          cancelReceiptVoucher({
            voucherId: voucher._id,
            reason: "Rollback integration test",
            cancelledBy: user._id,
          }),
        ).rejects.toThrow("Simulated second ledger write failure");
      } finally {
        ledgerCreateSpy.mockRestore();
      }

      const unchangedVoucher = await Voucher.findById(voucher._id);
      const unchangedCustomer = await Party.findById(customer._id);

      expect(unchangedVoucher.status).toBe("posted");
      expect(unchangedVoucher.unallocatedAmount).toBe(100);
      expect(unchangedVoucher.allocations).toHaveLength(1);
      expect(unchangedVoucher.allocations[0].allocatedAmount).toBe(150);

      expect(unchangedCustomer.receivableBalance).toBe(
        customerBefore.receivableBalance,
      );
      expect(unchangedCustomer.payableBalance).toBe(
        customerBefore.payableBalance,
      );

      expect(
        await PartyLedger.countDocuments({ referenceId: voucher._id }),
      ).toBe(ledgerCountBefore);
    });

    test("rolls back Payment Voucher cancellation when the second ledger write fails", async () => {
      const purchase = await seedReceivedPurchase({
        quantity: 2,
        unitPrice: 100,
      });

      const voucher = await createPaymentVoucher({
        partyId: supplier._id,
        amount: 250,
        paymentMethod: "cash",
        allocationMode: "advance",
        createdBy: user._id,
      });

      await applyAdvanceAdjustment({
        voucherId: voucher._id,
        documentId: purchase._id,
        amount: 150,
        performedBy: user._id,
      });

      const supplierBefore = await Party.findById(supplier._id);

      const ledgerCountBefore = await PartyLedger.countDocuments({
        referenceId: voucher._id,
      });

      // First ledger write succeeds. Second ledger write fails.
      const originalCreate = PartyLedger.create.bind(PartyLedger);

      const ledgerCreateSpy = jest.spyOn(PartyLedger, "create");

      ledgerCreateSpy
        .mockImplementationOnce((...args) => originalCreate(...args))
        .mockRejectedValueOnce(
          new Error("Simulated second ledger write failure"),
        );

      try {
        await expect(
          cancelPaymentVoucher({
            voucherId: voucher._id,
            reason: "Rollback integration test",
            cancelledBy: user._id,
          }),
        ).rejects.toThrow("Simulated second ledger write failure");
      } finally {
        ledgerCreateSpy.mockRestore();
      }

      const unchangedVoucher = await Voucher.findById(voucher._id);
      const unchangedSupplier = await Party.findById(supplier._id);

      expect(unchangedVoucher.status).toBe("posted");
      expect(unchangedVoucher.unallocatedAmount).toBe(100);
      expect(unchangedVoucher.allocations).toHaveLength(1);
      expect(unchangedVoucher.allocations[0].allocatedAmount).toBe(150);

      expect(unchangedSupplier.payableBalance).toBe(
        supplierBefore.payableBalance,
      );
      expect(unchangedSupplier.receivableBalance).toBe(
        supplierBefore.receivableBalance,
      );

      expect(
        await PartyLedger.countDocuments({ referenceId: voucher._id }),
      ).toBe(ledgerCountBefore);
    });
  });
});
