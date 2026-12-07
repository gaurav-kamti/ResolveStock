const {
  generateSalesInvoiceHtml,
} = require("../../src/modules/sales/templates/salesInvoice.template");
const {
  generatePurchaseInvoiceHtml,
} = require("../../src/modules/purchases/templates/purchaseInvoice.template");

describe("Invoice template quantity formatting", () => {
  const quantities = [1, 1.5, 1.23, 1.234567];
  const expectedStrings = ["1", "1.5", "1.23", "1.234567"];

  test("generateSalesInvoiceHtml formats item quantities with formatQuantity and preserves monetary formatting", () => {
    const html = generateSalesInvoiceHtml({
      invoiceNumber: "INV-000010",
      invoiceDate: "2026-12-01T00:00:00.000Z",
      status: "completed",
      documentType: "sales_invoice",
      taxType: "not_applicable",
      businessName: "Test Biz",
      customerName: "Test Customer",
      items: quantities.map((qty, idx) => ({
        productName: `Item ${idx + 1}`,
        sku: `SKU-${idx + 1}`,
        hsnCode: "1001",
        quantity: qty,
        unitSymbol: "L",
        unitPrice: 100,
        discountAmount: 5,
        taxableAmount: 95,
        gstRate: 0,
        taxAmount: 0,
        totalAmount: 95,
      })),
      subtotal: 400,
      discountTotal: 20,
      taxableAmount: 380,
      taxTotal: 0,
      grandTotal: 380,
    });

    for (const expected of expectedStrings) {
      expect(html).toContain(`<td class="right">${expected}</td>`);
    }
    expect(html).not.toContain('<td class="right">1.00</td>');
    expect(html).not.toContain('<td class="right">1.50</td>');

    // Monetary fields remain formatted to 2 decimals
    expect(html).toContain('<td class="right">100.00</td>');
    expect(html).toContain('<td class="right">5.00</td>');
    expect(html).toContain('<td class="right">95.00</td>');
    expect(html).toContain("380.00");
  });

  test("generatePurchaseInvoiceHtml formats item quantities with formatQuantity and preserves monetary formatting", () => {
    const html = generatePurchaseInvoiceHtml({
      purchaseNumber: "PUR-000010",
      purchaseDate: "2026-12-01T00:00:00.000Z",
      status: "received",
      taxType: "not_applicable",
      supplierName: "Test Supplier",
      items: quantities.map((qty, idx) => ({
        productName: `Item ${idx + 1}`,
        sku: `SKU-${idx + 1}`,
        hsnCode: "1001",
        quantity: qty,
        unitSymbol: "kg",
        unitPrice: 200,
        discountAmount: 10,
        taxableAmount: 190,
        gstRate: 0,
        taxAmount: 0,
        totalAmount: 190,
        additionalCostAllocated: 0,
      })),
      subtotal: 800,
      discountTotal: 40,
      taxableAmount: 760,
      additionalCostTotal: 0,
      taxTotal: 0,
      grandTotal: 760,
    });

    for (const expected of expectedStrings) {
      expect(html).toContain(`<td class="right">${expected}</td>`);
    }
    expect(html).not.toContain('<td class="right">1.00</td>');
    expect(html).not.toContain('<td class="right">1.50</td>');

    // Monetary fields remain formatted to 2 decimals
    expect(html).toContain('<td class="right">200.00</td>');
    expect(html).toContain('<td class="right">10.00</td>');
    expect(html).toContain('<td class="right">190.00</td>');
    expect(html).toContain("760.00");
  });
});
