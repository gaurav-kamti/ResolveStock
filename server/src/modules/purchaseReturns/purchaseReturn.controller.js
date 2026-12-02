const {
  createPurchaseReturn,
  getPurchaseReturns,
  getPurchaseReturnById,
  cancelPurchaseReturn,
} = require("./purchaseReturn.service");

// Create a purchase return.
const createPurchaseReturnController = async (req, res) => {
  const { purchase, returnDate, items, reason, notes } = req.validated.body;

  const purchaseReturn = await createPurchaseReturn({
    purchaseId: purchase,
    returnDate,
    items,
    reason,
    notes,
    performedBy: req.user.id,
  });

  return res.status(201).json({
    success: true,
    message: "Purchase return created successfully.",
    data: purchaseReturn,
  });
};

// Get purchase returns with filters and pagination.
const getPurchaseReturnsController = async (req, res) => {
  const result = await getPurchaseReturns(req.validated.query);

  return res.status(200).json({
    success: true,
    message: "Purchase returns fetched successfully.",
    data: result.purchaseReturns,
    pagination: result.pagination,
  });
};

// Get one purchase return by ID.
const getPurchaseReturnByIdController = async (req, res) => {
  const { purchaseReturnId } = req.validated.params;

  const purchaseReturn = await getPurchaseReturnById(purchaseReturnId);

  return res.status(200).json({
    success: true,
    message: "Purchase return fetched successfully.",
    data: purchaseReturn,
  });
};

// Cancel a posted purchase return.
const cancelPurchaseReturnController = async (req, res) => {
  const { reason } = req.validated.body;
  const { purchaseReturnId } = req.validated.params;

  const purchaseReturn = await cancelPurchaseReturn({
    returnId: purchaseReturnId,
    reason,
    performedBy: req.user.id,
  });

  return res.status(200).json({
    success: true,
    message: "Purchase return cancelled successfully.",
    data: purchaseReturn,
  });
};

module.exports = {
  createPurchaseReturnController,
  getPurchaseReturnsController,
  getPurchaseReturnByIdController,
  cancelPurchaseReturnController,
};
