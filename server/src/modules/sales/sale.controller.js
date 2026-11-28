const {
  createSale,
  completeSale,
  cancelSale,
  getSales,
  getSaleById,
} = require("./sale.service");

const {
  generateSalesInvoiceHtml,
} = require("./templates/salesInvoice.template");

// Create a draft sales invoice.
const createSaleController = async (req, res) => {
  const sale = await createSale({
    customerId: req.body.customer,
    invoiceDate: req.body.invoiceDate,
    items: req.body.items,
    notes: req.body.notes,
    placeOfSupplyStateCode: req.body.placeOfSupplyStateCode,
    createdBy: req.user.id,
  });

  return res.status(201).json({
    success: true,
    message: "Sales invoice created successfully.",
    data: sale,
  });
};

// Complete a draft sales invoice.
const completeSaleController = async (req, res) => {
  const sale = await completeSale({
    saleId: req.params.saleId,
    performedBy: req.user.id,
  });

  return res.status(200).json({
    success: true,
    message: "Sales invoice completed successfully.",
    data: sale,
  });
};

// Cancel a completed sales invoice.
const cancelSaleController = async (req, res) => {
  const sale = await cancelSale({
    saleId: req.params.saleId,
    reason: req.body.reason,
    cancelledBy: req.user.id,
  });

  return res.status(200).json({
    success: true,
    message: "Sales invoice cancelled successfully.",
    data: sale,
  });
};

// Get sales invoices with filters and pagination.
const getSalesController = async (req, res) => {
  const result = await getSales(req.validated.query);

  return res.status(200).json({
    success: true,
    message: "Sales invoices fetched successfully.",
    data: result.sales,
    pagination: result.pagination,
  });
};

// Get a single sales invoice by ID.
const getSaleByIdController = async (req, res) => {
  const sale = await getSaleById(req.params.saleId);

  return res.status(200).json({
    success: true,
    message: "Sales invoice fetched successfully.",
    data: sale,
  });
};

const printSaleController = async (req, res) => {
  const sale = await getSaleById(req.params.saleId);

  const html = generateSalesInvoiceHtml(sale);

  return res.status(200).type("html").send(html);
};

module.exports = {
  createSaleController,
  completeSaleController,
  cancelSaleController,
  getSalesController,
  getSaleByIdController,
  printSaleController,
};
