const {
  createSalesReturn,
  getSalesReturns,
  getSalesReturnById,
  cancelSalesReturn,
} = require("./salesReturn.service");

// Create a sales return.
const createSalesReturnController = async (req, res) => {
  const salesReturn = await createSalesReturn({
    saleId: req.body.sale,
    returnDate: req.body.returnDate,
    items: req.body.items,
    reason: req.body.reason,
    notes: req.body.notes,
    createdBy: req.user.id,
  });

  return res.status(201).json({
    success: true,
    message: "Sales return created successfully.",
    data: salesReturn,
  });
};

// Get sales returns with filters and pagination.
const getSalesReturnsController = async (req, res) => {
  const result = await getSalesReturns(req.validated.query);

  return res.status(200).json({
    success: true,
    message: "Sales returns fetched successfully.",
    data: result.salesReturns,
    pagination: result.pagination,
  });
};

// Get a single sales return by ID.
const getSalesReturnByIdController = async (req, res) => {
  const salesReturn = await getSalesReturnById(req.params.salesReturnId);

  return res.status(200).json({
    success: true,
    message: "Sales return fetched successfully.",
    data: salesReturn,
  });
};

// Cancel a posted sales return.
const cancelSalesReturnController = async (req, res) => {
  const salesReturn = await cancelSalesReturn({
    salesReturnId: req.params.salesReturnId,
    reason: req.body.reason,
    cancelledBy: req.user.id,
  });

  return res.status(200).json({
    success: true,
    message: "Sales return cancelled successfully.",
    data: salesReturn,
  });
};

module.exports = {
  createSalesReturnController,
  getSalesReturnsController,
  getSalesReturnByIdController,
  cancelSalesReturnController,
};
