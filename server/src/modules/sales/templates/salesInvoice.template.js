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
  const amount = Number(value) || 0;

  return new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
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

  const convertBelowThousand = (number) => {
    let words = "";

    if (number >= 100) {
      words += `${ones[Math.floor(number / 100)]} Hundred `;
      number %= 100;
    }

    if (number >= 20) {
      words += `${tens[Math.floor(number / 10)]} `;
      number %= 10;
    }

    if (number > 0) {
      words += `${ones[number]} `;
    }

    return words.trim();
  };

  const convertNumber = (number) => {
    if (number === 0) return "Zero";

    const parts = [];

    const crore = Math.floor(number / 10000000);
    number %= 10000000;

    const lakh = Math.floor(number / 100000);
    number %= 100000;

    const thousand = Math.floor(number / 1000);
    number %= 1000;

    if (crore) {
      parts.push(`${convertBelowThousand(crore)} Crore`);
    }

    if (lakh) {
      parts.push(`${convertBelowThousand(lakh)} Lakh`);
    }

    if (thousand) {
      parts.push(`${convertBelowThousand(thousand)} Thousand`);
    }

    if (number) {
      parts.push(convertBelowThousand(number));
    }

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

const getDocumentTitle = (documentType) => {
  const titles = {
    tax_invoice: "TAX INVOICE",
    bill_of_supply: "BILL OF SUPPLY",
    sales_invoice: "SALES INVOICE",
  };

  return titles[documentType] || "SALES INVOICE";
};

const getStatusLabel = (status) => {
  const labels = {
    draft: "DRAFT",
    completed: "ISSUED",
    cancelled: "CANCELLED",
  };

  return labels[status] || String(status || "").toUpperCase();
};

const renderAddress = (details) => {
  return [details.address, details.city, details.state, details.pincode]
    .filter(Boolean)
    .map(escapeHtml)
    .join(", ");
};

// GST columns are displayed only for tax invoices.
const renderItems = (items = [], showGstColumns = true) => {
  return items
    .map((item, index) => {
      const gstRate = Number(item.gstRate) || 0;

      return `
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

          ${
            showGstColumns
              ? `
                <td class="center">${gstRate.toFixed(2)}%</td>
                <td class="right">${formatCurrency(item.taxAmount)}</td>
              `
              : ""
          }

          <td class="right">${formatCurrency(item.totalAmount)}</td>
        </tr>
      `;
    })
    .join("");
};

const generateSalesInvoiceHtml = (sale) => {
  if (!sale || !sale.invoiceNumber) {
    throw new Error("Valid sales invoice data is required.");
  }

  const business = {
    name: sale.businessName || "",
    legalName: sale.businessLegalName || "",
    gstin: sale.businessGSTIN || "",
    pan: sale.businessPAN || "",
    address: sale.businessAddress || "",
    city: sale.businessCity || "",
    state: sale.businessState || "",
    stateCode: sale.businessStateCode || "",
    pincode: sale.businessPincode || "",
    phone: sale.businessPhone || "",
    email: sale.businessEmail || "",
    website: sale.businessWebsite || "",
    logoUrl: sale.businessLogoUrl || "",
  };

  const customer = {
    name: sale.customerName || "",
    phone: sale.customerPhone || "",
    gstin: sale.customerGSTIN || "",
    address: sale.customerAddress || "",
    city: sale.customerCity || "",
    state: sale.customerState || "",
    stateCode: sale.customerStateCode || "",
    pincode: sale.customerPincode || "",
  };

  const isCancelled = sale.status === "cancelled";
  const isDraft = sale.status === "draft";

  const isTaxInvoice = sale.documentType === "tax_invoice";

  const hasGst = isTaxInvoice && Number(sale.taxTotal) > 0;

  const logoHtml = business.logoUrl
    ? `<img class="business-logo" src="${escapeHtml(business.logoUrl)}" alt="Business logo">`
    : "";

  const gstSummary = hasGst
    ? `
        <div class="summary-row">
          <span>CGST</span>
          <strong>₹ ${formatCurrency(sale.totalCGST)}</strong>
        </div>

        <div class="summary-row">
          <span>SGST</span>
          <strong>₹ ${formatCurrency(sale.totalSGST)}</strong>
        </div>

        <div class="summary-row">
          <span>IGST</span>
          <strong>₹ ${formatCurrency(sale.totalIGST)}</strong>
        </div>
      `
    : "";

  const statusWatermark = isCancelled
    ? `<div class="watermark cancelled-watermark">CANCELLED</div>`
    : isDraft
      ? `<div class="watermark draft-watermark">DRAFT</div>`
      : "";

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">

  <title>
    ${escapeHtml(sale.invoiceNumber)} - ${getDocumentTitle(sale.documentType)}
  </title>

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
      gap: 10px;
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

    .invoice {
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
      z-index: 0;
      white-space: nowrap;
    }

    .draft-watermark {
      color: #777;
    }

    .cancelled-watermark {
      color: #d00000;
      opacity: 0.18;
    }

    .invoice-content {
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

    .business-details {
      flex: 1;
    }

    .business-name {
      font-size: 22px;
      font-weight: bold;
      margin-bottom: 5px;
    }

    .business-logo {
      max-width: 100px;
      max-height: 75px;
      object-fit: contain;
      margin-bottom: 8px;
    }

    .document-heading {
      min-width: 170px;
      text-align: right;
    }

    .document-heading h1 {
      margin: 0 0 8px;
      font-size: 21px;
    }

    .status {
      display: inline-block;
      padding: 5px 10px;
      border: 1px solid #555;
      font-weight: bold;
      letter-spacing: 1px;
    }

    .status.cancelled {
      color: #b00020;
      border-color: #b00020;
    }

    .status.draft {
      color: #666;
      border-color: #888;
    }

    .status.completed {
      color: #176b35;
      border-color: #176b35;
    }

    .invoice-meta {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px 24px;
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

    .parties {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
      margin: 18px 0;
    }

    .party-box {
      border: 1px solid #ccc;
      padding: 12px;
      min-height: 110px;
    }

    .section-heading {
      margin: 0 0 8px;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: #555;
    }

    .party-name {
      font-size: 14px;
      font-weight: bold;
      margin-bottom: 6px;
    }

    .muted {
      margin-top: 3px;
      color: #666;
      font-size: 10px;
    }

    .items-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 16px;
      font-size: 10px;
    }

    .items-table th,
    .items-table td {
      border: 1px solid #ccc;
      padding: 7px 5px;
      vertical-align: top;
    }

    .items-table th {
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

    .amount-words {
      border: 1px solid #ccc;
      padding: 12px;
      line-height: 1.6;
    }

    .summary {
      border: 1px solid #ccc;
      padding: 12px;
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

    .notes {
      margin-top: 20px;
      padding: 12px;
      border: 1px solid #ccc;
      white-space: pre-wrap;
    }

    .supply-details {
      margin-top: 15px;
      padding: 10px;
      background: #f7f7f7;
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

    .cancel-reason {
      margin-top: 14px;
      padding: 10px;
      color: #a00000;
      border: 1px solid #a00000;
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

      .invoice {
        width: 210mm;
        min-height: 297mm;
        margin: 0;
        padding: 15mm;
        box-shadow: none;
      }

      .items-table tr,
      .party-box,
      .summary,
      .amount-words {
        break-inside: avoid;
      }

      .watermark {
        position: fixed;
      }
    }
  </style>
</head>

<body>
  <div class="toolbar">
    <button onclick="window.print()">Print / Save as PDF</button>
  </div>

  <main class="invoice">
    ${statusWatermark}

    <div class="invoice-content">

      <header class="header">
        <div class="business-details">
          ${logoHtml}

          <div class="business-name">
            ${escapeHtml(business.name || business.legalName || "Business")}
          </div>

          ${
            business.legalName && business.legalName !== business.name
              ? `<div>${escapeHtml(business.legalName)}</div>`
              : ""
          }

          <div>${renderAddress(business)}</div>

          ${business.phone ? `<div>Phone: ${escapeHtml(business.phone)}</div>` : ""}
          ${business.email ? `<div>Email: ${escapeHtml(business.email)}</div>` : ""}
          ${business.website ? `<div>Website: ${escapeHtml(business.website)}</div>` : ""}
          ${business.gstin ? `<div><strong>GSTIN:</strong> ${escapeHtml(business.gstin)}</div>` : ""}
          ${business.pan ? `<div><strong>PAN:</strong> ${escapeHtml(business.pan)}</div>` : ""}
        </div>

        <div class="document-heading">
          <h1>${getDocumentTitle(sale.documentType)}</h1>

          <div class="status ${escapeHtml(sale.status)}">
            ${getStatusLabel(sale.status)}
          </div>
        </div>
      </header>

      <section class="invoice-meta">
        <div class="meta-item">
          <span>Invoice Number</span>
          <strong>${escapeHtml(sale.invoiceNumber)}</strong>
        </div>

        <div class="meta-item">
          <span>Invoice Date</span>
          <strong>${formatDate(sale.invoiceDate)}</strong>
        </div>

        <div class="meta-item">
          <span>GST Registration</span>
          <strong>${escapeHtml(sale.gstRegistrationType || "-").toUpperCase()}</strong>
        </div>

        <div class="meta-item">
          <span>Place of Supply</span>
          <strong>
            ${escapeHtml(sale.placeOfSupplyState || "-")}
            ${
              sale.placeOfSupplyStateCode
                ? ` (${escapeHtml(sale.placeOfSupplyStateCode)})`
                : ""
            }
          </strong>
        </div>
      </section>

      <section class="parties">
        <div class="party-box">
          <h2 class="section-heading">Bill From</h2>

          <div class="party-name">
            ${escapeHtml(business.name || business.legalName || "-")}
          </div>

          <div>${renderAddress(business)}</div>

          ${business.gstin ? `<div>GSTIN: ${escapeHtml(business.gstin)}</div>` : ""}
          ${business.stateCode ? `<div>State Code: ${escapeHtml(business.stateCode)}</div>` : ""}
        </div>

        <div class="party-box">
          <h2 class="section-heading">Bill To</h2>

          <div class="party-name">${escapeHtml(customer.name || "-")}</div>

          <div>${renderAddress(customer)}</div>

          ${customer.phone ? `<div>Phone: ${escapeHtml(customer.phone)}</div>` : ""}
          ${customer.gstin ? `<div>GSTIN: ${escapeHtml(customer.gstin)}</div>` : ""}
          ${customer.stateCode ? `<div>State Code: ${escapeHtml(customer.stateCode)}</div>` : ""}
        </div>
      </section>

      <table class="items-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Item Description</th>
            <th>HSN/SAC</th>
            <th>Qty</th>
            <th>Unit</th>
            <th>Rate (₹)</th>
            <th>Discount (₹)</th>
            <th>Taxable (₹)</th>

            ${
              isTaxInvoice
                ? `
                  <th>GST %</th>
                  <th>Tax (₹)</th>
                `
                : ""
            }

            <th>Amount (₹)</th>
          </tr>
        </thead>

        <tbody>
          ${renderItems(sale.items, isTaxInvoice)}
        </tbody>
      </table>

      <section class="bottom-section">
        <div class="amount-words">
          <strong>Amount in Words</strong>
          <div>${escapeHtml(amountToWords(sale.grandTotal))}</div>
        </div>

        <div class="summary">
          <div class="summary-row">
            <span>Subtotal</span>
            <strong>₹ ${formatCurrency(sale.subtotal)}</strong>
          </div>

          <div class="summary-row">
            <span>Discount</span>
            <strong>₹ ${formatCurrency(sale.discountTotal)}</strong>
          </div>

          <div class="summary-row">
            <span>Taxable Amount</span>
            <strong>₹ ${formatCurrency(sale.taxableAmount)}</strong>
          </div>

          ${gstSummary}

          ${
            isTaxInvoice
              ? `
                <div class="summary-row">
                  <span>Total Tax</span>
                  <strong>₹ ${formatCurrency(sale.taxTotal)}</strong>
                </div>
              `
              : ""
          }

          <div class="summary-row grand-total">
            <span>Grand Total</span>
            <strong>₹ ${formatCurrency(sale.grandTotal)}</strong>
          </div>
        </div>
      </section>

      <section class="supply-details">
        <strong>Tax Type:</strong>
        ${escapeHtml((sale.taxType || "not_applicable").replace(/_/g, " ").toUpperCase())}
      </section>

      ${
        sale.notes
          ? `
            <section class="notes">
              <strong>Notes</strong>
              <div>${escapeHtml(sale.notes)}</div>
            </section>
          `
          : ""
      }

      ${
        isCancelled
          ? `
            <div class="cancel-reason">
              <strong>Cancellation Date:</strong>
              ${formatDate(sale.cancelledAt)}

              ${
                sale.cancelledReason
                  ? `
                    <div style="margin-top: 6px;">
                      <strong>Cancellation Reason:</strong>
                      ${escapeHtml(sale.cancelledReason)}
                    </div>
                  `
                  : ""
              }
            </div>
          `
          : ""
      }

      <footer class="footer">
        <div>
          <strong>Thank you for your business.</strong>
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
  generateSalesInvoiceHtml,
};
