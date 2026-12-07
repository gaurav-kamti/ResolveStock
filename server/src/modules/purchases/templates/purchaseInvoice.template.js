const { formatQuantity } = require("../../../utils/quantity");

const escapeHtml = (value = "") => {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
};

const formatCurrency = (value = 0) => {
  return new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);
};

const formatDate = (date) => {
  if (!date) return "-";

  const parsedDate = new Date(date);

  if (Number.isNaN(parsedDate.getTime())) return "-";

  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(parsedDate);
};

const amountToWords = (amount) => {
  const number = Math.round((Number(amount) || 0) * 100) / 100;

  const ones = [
    "",
    "One",
    "Two",
    "Three",
    "Four",
    "Five",
    "Six",
    "Seven",
    "Eight",
    "Nine",
    "Ten",
    "Eleven",
    "Twelve",
    "Thirteen",
    "Fourteen",
    "Fifteen",
    "Sixteen",
    "Seventeen",
    "Eighteen",
    "Nineteen",
  ];

  const tens = [
    "",
    "",
    "Twenty",
    "Thirty",
    "Forty",
    "Fifty",
    "Sixty",
    "Seventy",
    "Eighty",
    "Ninety",
  ];

  const belowThousand = (value) => {
    let words = "";

    if (value >= 100) {
      words += `${ones[Math.floor(value / 100)]} Hundred `;
      value %= 100;
    }

    if (value >= 20) {
      words += `${tens[Math.floor(value / 10)]} `;
      value %= 10;
    }

    if (value > 0) {
      words += `${ones[value]} `;
    }

    return words.trim();
  };

  const convertNumber = (value) => {
    if (value === 0) return "Zero";

    const parts = [];

    const crore = Math.floor(value / 10000000);
    value %= 10000000;

    const lakh = Math.floor(value / 100000);
    value %= 100000;

    const thousand = Math.floor(value / 1000);
    value %= 1000;

    if (crore) parts.push(`${belowThousand(crore)} Crore`);
    if (lakh) parts.push(`${belowThousand(lakh)} Lakh`);
    if (thousand) parts.push(`${belowThousand(thousand)} Thousand`);
    if (value) parts.push(belowThousand(value));

    return parts.join(" ");
  };

  const rupees = Math.floor(number);
  const paise = Math.round((number - rupees) * 100);

  let result = `Indian Rupees ${convertNumber(rupees)}`;

  if (paise > 0) {
    result += ` and ${convertNumber(paise)} Paise`;
  }

  return `${result} Only`;
};

const getStatusLabel = (status) => {
  const labels = {
    draft: "DRAFT",
    received: "RECEIVED",
    cancelled: "CANCELLED",
  };

  return labels[status] || String(status || "").toUpperCase();
};

const renderAddress = (supplier) => {
  if (!supplier) return "-";

  return (
    [supplier.address, supplier.city, supplier.state, supplier.pincode]
      .filter(Boolean)
      .map(escapeHtml)
      .join(", ") || "-"
  );
};

const renderItems = (items = []) => {
  return items
    .map(
      (item, index) => `
    <tr>
      <td class="center">${index + 1}</td>

      <td>
        <strong>${escapeHtml(item.productName)}</strong>
        ${
          item.sku
            ? `<div class="muted">SKU: ${escapeHtml(item.sku)}</div>`
            : ""
        }
      </td>

      <td class="center">${escapeHtml(item.hsnCode || "-")}</td>

      <td class="right">${formatQuantity(item.quantity)}</td>

      <td class="center">
        ${escapeHtml(item.unitSymbol || item.unitName || "-")}
      </td>

      <td class="right">${formatCurrency(item.unitPrice)}</td>

      <td class="right">${formatCurrency(item.discountAmount)}</td>

      <td class="right">${formatCurrency(item.taxableAmount)}</td>

      <td class="center">
        ${(Number(item.gstRate) || 0).toFixed(2)}%
      </td>

      <td class="right">${formatCurrency(item.taxAmount)}</td>

      <td class="right">${formatCurrency(item.totalAmount)}</td>

      <td class="right">
        ${formatCurrency(item.additionalCostAllocated)}
      </td>
    </tr>
  `,
    )
    .join("");
};

const renderAdditionalCosts = (costs = []) => {
  if (!costs.length) {
    return `<div class="muted">No additional costs recorded.</div>`;
  }

  return `
    <table class="cost-table">
      <thead>
        <tr>
          <th>Cost Description</th>
          <th class="right">Amount (₹)</th>
        </tr>
      </thead>

      <tbody>
        ${costs
          .map(
            (cost) => `
          <tr>
            <td>${escapeHtml(cost.name)}</td>
            <td class="right">${formatCurrency(cost.amount)}</td>
          </tr>
        `,
          )
          .join("")}
      </tbody>
    </table>
  `;
};

const generatePurchaseInvoiceHtml = (purchase) => {
  if (!purchase || !purchase.purchaseNumber) {
    throw new Error("Valid purchase data is required.");
  }

  const supplier = purchase.supplier || {};

  const isCancelled = purchase.status === "cancelled";
  const isDraft = purchase.status === "draft";

  const statusWatermark = isCancelled
    ? `<div class="watermark cancelled-watermark">CANCELLED</div>`
    : isDraft
      ? `<div class="watermark draft-watermark">DRAFT</div>`
      : "";

  const hasGst = Number(purchase.taxTotal) > 0;

  const gstSummary = hasGst
    ? `
    <div class="summary-row">
      <span>CGST</span>
      <strong>₹ ${formatCurrency(purchase.totalCGST)}</strong>
    </div>

    <div class="summary-row">
      <span>SGST</span>
      <strong>₹ ${formatCurrency(purchase.totalSGST)}</strong>
    </div>

    <div class="summary-row">
      <span>IGST</span>
      <strong>₹ ${formatCurrency(purchase.totalIGST)}</strong>
    </div>

    <div class="summary-row">
      <span>Total Tax</span>
      <strong>₹ ${formatCurrency(purchase.taxTotal)}</strong>
    </div>
  `
    : "";

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">

  <title>${escapeHtml(purchase.purchaseNumber)} - Purchase Record</title>

  <style>
    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      padding: 24px;
      background: #f1f1f1;
      color: #222;
      font-family: Arial, Helvetica, sans-serif;
      font-size: 12px;
    }

    .toolbar {
      max-width: 210mm;
      margin: 0 auto 16px;
      display: flex;
      justify-content: flex-end;
    }

    .toolbar button {
      border: none;
      padding: 10px 18px;
      background: #222;
      color: white;
      cursor: pointer;
      border-radius: 4px;
      font-size: 13px;
    }

    .document {
      position: relative;
      overflow: hidden;
      width: 210mm;
      min-height: 297mm;
      margin: auto;
      padding: 15mm;
      background: white;
      box-shadow: 0 2px 12px rgba(0, 0, 0, 0.12);
    }

    .watermark {
      position: absolute;
      top: 42%;
      left: 50%;
      transform: translate(-50%, -50%) rotate(-35deg);
      font-size: 75px;
      font-weight: 800;
      letter-spacing: 8px;
      opacity: 0.12;
      pointer-events: none;
      white-space: nowrap;
      z-index: 0;
    }

    .draft-watermark {
      color: #777;
    }

    .cancelled-watermark {
      color: #d00000;
      opacity: 0.18;
    }

    .document-content {
      position: relative;
      z-index: 1;
    }

    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 20px;
      border-bottom: 2px solid #222;
      padding-bottom: 16px;
    }

    .heading h1 {
      margin: 0 0 8px;
      font-size: 22px;
    }

    .heading p {
      margin: 4px 0;
      color: #555;
    }

    .document-type {
      text-align: right;
      min-width: 150px;
    }

    .document-type h2 {
      margin: 0 0 10px;
      font-size: 19px;
    }

    .status {
      display: inline-block;
      padding: 5px 10px;
      border: 1px solid #555;
      font-weight: bold;
      letter-spacing: 1px;
    }

    .status.received {
      color: #176b35;
      border-color: #176b35;
    }

    .status.draft {
      color: #666;
      border-color: #888;
    }

    .status.cancelled {
      color: #b00020;
      border-color: #b00020;
    }

    .meta {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px 24px;
      margin: 16px 0;
      padding: 12px;
      background: #f7f7f7;
    }

    .meta-item {
      display: flex;
      justify-content: space-between;
      gap: 10px;
    }

    .meta-item span {
      color: #555;
    }

    .supplier-box {
      border: 1px solid #ccc;
      padding: 12px;
      margin: 18px 0;
      min-height: 110px;
    }

    .section-heading {
      margin: 0 0 8px;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: #555;
    }

    .supplier-name {
      font-size: 15px;
      font-weight: bold;
      margin-bottom: 6px;
    }

    .muted {
      margin-top: 3px;
      color: #666;
      font-size: 10px;
    }

    .items-table,
    .cost-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 14px;
      font-size: 9px;
    }

    .items-table th,
    .items-table td,
    .cost-table th,
    .cost-table td {
      border: 1px solid #ccc;
      padding: 7px 5px;
      vertical-align: top;
    }

    .items-table th,
    .cost-table th {
      background: #eee;
      font-weight: bold;
      text-align: center;
    }

    .center {
      text-align: center;
    }

    .right {
      text-align: right;
      white-space: nowrap;
    }

    .bottom-section {
      display: grid;
      grid-template-columns: 1fr 230px;
      gap: 20px;
      margin-top: 20px;
    }

    .amount-words,
    .summary,
    .additional-costs {
      border: 1px solid #ccc;
      padding: 12px;
    }

    .amount-words {
      line-height: 1.6;
    }

    .summary-row {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      padding: 5px 0;
      border-bottom: 1px solid #eee;
    }

    .grand-total {
      margin-top: 6px;
      padding-top: 10px;
      border-top: 2px solid #222;
      font-size: 15px;
      font-weight: bold;
    }

    .additional-costs {
      margin-top: 18px;
    }

    .additional-note {
      margin-top: 8px;
      color: #666;
      font-size: 10px;
    }

    .notes {
      margin-top: 20px;
      padding: 12px;
      border: 1px solid #ccc;
      white-space: pre-wrap;
    }

    .cancel-details {
      margin-top: 14px;
      padding: 10px;
      color: #a00000;
      border: 1px solid #a00000;
    }

    .footer {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 20px;
      margin-top: 45px;
    }

    .signature {
      width: 220px;
      text-align: center;
      border-top: 1px solid #555;
      padding-top: 8px;
    }

    @page {
      size: A4;
      margin: 0;
    }

    @media print {
      body {
        padding: 0;
        background: white;
      }

      .toolbar {
        display: none;
      }

      .document {
        width: 210mm;
        min-height: 297mm;
        margin: 0;
        padding: 15mm;
        box-shadow: none;
      }

      .items-table tr,
      .supplier-box,
      .summary,
      .amount-words,
      .additional-costs {
        break-inside: avoid;
      }
    }
  </style>
</head>

<body>
  <div class="toolbar">
    <button onclick="window.print()">Print / Save as PDF</button>
  </div>

  <main class="document">
    ${statusWatermark}

    <div class="document-content">

      <header class="header">
        <div class="heading">
          <h1>ResolveStock</h1>
          <p>Purchase Management Record</p>
          <p>Internal purchase document</p>
        </div>

        <div class="document-type">
          <h2>PURCHASE RECORD</h2>
          <div class="status ${escapeHtml(purchase.status)}">
            ${getStatusLabel(purchase.status)}
          </div>
        </div>
      </header>

      <section class="meta">
        <div class="meta-item">
          <span>Purchase Number</span>
          <strong>${escapeHtml(purchase.purchaseNumber)}</strong>
        </div>

        <div class="meta-item">
          <span>Purchase Date</span>
          <strong>${formatDate(purchase.purchaseDate)}</strong>
        </div>

        <div class="meta-item">
          <span>Supplier Invoice Number</span>
          <strong>${escapeHtml(purchase.supplierInvoiceNumber || "-")}</strong>
        </div>

        <div class="meta-item">
          <span>Supplier Invoice Date</span>
          <strong>${formatDate(purchase.supplierInvoiceDate)}</strong>
        </div>

        <div class="meta-item">
          <span>Tax Type</span>
          <strong>
            ${escapeHtml(
              (purchase.taxType || "not_applicable")
                .replace(/_/g, " ")
                .toUpperCase(),
            )}
          </strong>
        </div>

        <div class="meta-item">
          <span>Created By</span>
          <strong>${escapeHtml(purchase.createdBy?.name || "-")}</strong>
        </div>
      </section>

      <section class="supplier-box">
        <h2 class="section-heading">Purchased From / Supplier</h2>

        <div class="supplier-name">
          ${escapeHtml(purchase.supplierName || supplier.name || "-")}
        </div>

        <div>${renderAddress(supplier)}</div>

        ${
          supplier.phone
            ? `<div>Phone: ${escapeHtml(supplier.phone)}</div>`
            : ""
        }

        ${
          supplier.email
            ? `<div>Email: ${escapeHtml(supplier.email)}</div>`
            : ""
        }

        ${
          purchase.supplierGSTIN
            ? `<div><strong>GSTIN:</strong> ${escapeHtml(purchase.supplierGSTIN)}</div>`
            : ""
        }
      </section>

      <table class="items-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Item Description</th>
            <th>HSN</th>
            <th>Qty</th>
            <th>Unit</th>
            <th>Rate (₹)</th>
            <th>Discount (₹)</th>
            <th>Taxable (₹)</th>
            <th>GST %</th>
            <th>Tax (₹)</th>
            <th>Amount (₹)</th>
            <th>Landed Cost Allocation (₹)</th>
          </tr>
        </thead>

        <tbody>
          ${renderItems(purchase.items)}
        </tbody>
      </table>

      <section class="bottom-section">
        <div class="amount-words">
          <strong>Supplier Invoice Amount in Words</strong>
          <div>${escapeHtml(amountToWords(purchase.grandTotal))}</div>
        </div>

        <div class="summary">
          <div class="summary-row">
            <span>Subtotal</span>
            <strong>₹ ${formatCurrency(purchase.subtotal)}</strong>
          </div>

          <div class="summary-row">
            <span>Discount</span>
            <strong>₹ ${formatCurrency(purchase.discountTotal)}</strong>
          </div>

          <div class="summary-row">
            <span>Taxable Amount</span>
            <strong>₹ ${formatCurrency(purchase.taxableAmount)}</strong>
          </div>

          ${gstSummary}

          <div class="summary-row grand-total">
            <span>Grand Total</span>
            <strong>₹ ${formatCurrency(purchase.grandTotal)}</strong>
          </div>
        </div>
      </section>

      <section class="additional-costs">
        <strong>Additional Inventory Costs</strong>

        ${renderAdditionalCosts(purchase.additionalCosts)}

        <div class="summary-row">
          <span>Total Additional Costs</span>
          <strong>₹ ${formatCurrency(purchase.additionalCostTotal)}</strong>
        </div>

        <div class="additional-note">
          These costs are allocated to inventory valuation.
          They are not included in the supplier invoice grand total
          or supplier payable amount.
        </div>
      </section>

      ${
        purchase.notes
          ? `
            <section class="notes">
              <strong>Notes</strong>
              <div>${escapeHtml(purchase.notes)}</div>
            </section>
          `
          : ""
      }

      ${
        isCancelled
          ? `
            <section class="cancel-details">
              <strong>Cancellation Date:</strong>
              ${formatDate(purchase.cancelledAt)}

              ${
                purchase.cancelledReason
                  ? `
                    <div style="margin-top: 6px;">
                      <strong>Cancellation Reason:</strong>
                      ${escapeHtml(purchase.cancelledReason)}
                    </div>
                  `
                  : ""
              }
            </section>
          `
          : ""
      }

      <footer class="footer">
        <div>
          <strong>Generated by ResolveStock</strong>
          <div class="muted">
            This is an internal purchase record, not a supplier-issued invoice.
          </div>
        </div>

        <div class="signature">
          Authorised Signatory
        </div>
      </footer>

    </div>
  </main>
</body>
</html>
`;
};

module.exports = {
  generatePurchaseInvoiceHtml,
};
