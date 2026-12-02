const {
  createPaymentVoucher,
  createReceiptVoucher,
  getVouchers,
  getVoucherById,
  cancelPaymentVoucher,
  cancelReceiptVoucher,
  applyAdvanceAdjustment,
} = require("./voucher.service");

// Create a Payment or Receipt Voucher.
const createVoucherController = async (req, res, next) => {
  try {
    const {
      voucherType,
      party,
      voucherDate,
      amount,
      paymentMethod,
      allocationMode,
      allocations,
      referenceNumber,
      bankName,
      chequeNumber,
      chequeDate,
      notes,
    } = req.validated.body;

    const voucherData = {
      partyId: party,
      voucherDate,
      amount,
      paymentMethod,
      allocationMode,
      allocations,
      referenceNumber,
      bankName,
      chequeNumber,
      chequeDate,
      notes,
      createdBy: req.user.id,
    };

    const voucher =
      voucherType === "payment"
        ? await createPaymentVoucher(voucherData)
        : await createReceiptVoucher(voucherData);

    return res.status(201).json({
      success: true,
      message:
        voucherType === "payment"
          ? "Payment voucher created successfully."
          : "Receipt voucher created successfully.",
      data: { voucher },
    });
  } catch (error) {
    return next(error);
  }
};

// Get all vouchers with filters and pagination.
const getVouchersController = async (req, res, next) => {
  try {
    const result = await getVouchers(req.validated.query);

    return res.status(200).json({
      success: true,
      message: "Vouchers fetched successfully.",
      data: result,
    });
  } catch (error) {
    return next(error);
  }
};

// Get a single voucher by ID.
const getVoucherByIdController = async (req, res, next) => {
  try {
    const { voucherId } = req.validated.params;
    const voucher = await getVoucherById(voucherId);

    return res.status(200).json({
      success: true,
      message: "Voucher fetched successfully.",
      data: { voucher },
    });
  } catch (error) {
    return next(error);
  }
};

// Cancel a Payment or Receipt Voucher.
const cancelVoucherController = async (req, res, next) => {
  try {
    const { voucherId } = req.validated.params;
    const { reason } = req.validated.body;

    const voucher = await getVoucherById(voucherId);

    const cancellationData = {
      voucherId,
      reason,
      cancelledBy: req.user.id,
    };

    const cancelledVoucher =
      voucher.voucherType === "payment"
        ? await cancelPaymentVoucher(cancellationData)
        : await cancelReceiptVoucher(cancellationData);

    return res.status(200).json({
      success: true,
      message:
        voucher.voucherType === "payment"
          ? "Payment voucher cancelled successfully."
          : "Receipt voucher cancelled successfully.",
      data: { voucher: cancelledVoucher },
    });
  } catch (error) {
    return next(error);
  }
};

// Apply an existing advance against a purchase bill or sales invoice.
const applyAdvanceAdjustmentController = async (req, res, next) => {
  try {
    const { voucherId } = req.validated.params;
    const { documentId, amount, note } = req.validated.body;

    const voucher = await applyAdvanceAdjustment({
      voucherId,
      documentId,
      amount,
      note,
      performedBy: req.user.id,
    });

    return res.status(200).json({
      success: true,
      message: "Advance adjusted against invoice successfully.",
      data: { voucher },
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  createVoucherController,
  getVouchersController,
  getVoucherByIdController,
  cancelVoucherController,
  applyAdvanceAdjustmentController,
};
