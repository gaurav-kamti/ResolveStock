    const express = require("express");

    const validate = require("../../middleware/validate.middleware");
    const { protect } = require("../auth/auth.middleware");

    const {
    createSalesReturnSchema,
    getSalesReturnByIdSchema,
    getSalesReturnsSchema,
    cancelSalesReturnSchema,
    } = require("./salesReturn.validation");

    const {
    createSalesReturnController,
    getSalesReturnsController,
    getSalesReturnByIdController,
    cancelSalesReturnController,
    } = require("./salesReturn.controller");

    const router = express.Router();

    // All sales return routes require authentication.
    router.use(protect);

    // Create a sales return.
    router.post(
    "/",
    validate(createSalesReturnSchema),
    createSalesReturnController,
    );

    // Get all sales returns.
    router.get("/", validate(getSalesReturnsSchema), getSalesReturnsController);

    // Get one sales return.
    router.get(
    "/:salesReturnId",
    validate(getSalesReturnByIdSchema),
    getSalesReturnByIdController,
    );

    // Cancel a posted sales return.
    router.patch(
    "/:salesReturnId/cancel",
    validate(cancelSalesReturnSchema),
    cancelSalesReturnController,
    );

    module.exports = router;
