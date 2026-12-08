const mongoose = require("mongoose");

const Product = require("../products/models/product.model");
const Stock = require("./models/stock.model");
const StockMovement = require("./models/stockMovement.model");

const {
  addQty,
  subQty,
  cmpQty,
  isValidNewQuantity,
  isValidInternalQuantity,
  assertValidQuantityForUnit,
} = require("../../utils/quantity");

const ApiError = require("../../utils/ApiError");

const INTERNAL_PRECISION_MOVEMENT_TYPES = new Set([
  "sales_return",
  "purchase_return",
  "sales_cancel",
  "sales_return_cancel",
  "purchase_cancel",
  "purchase_return_cancel",
]);

// Determine whether a movement increases or decreases stock.
const movementDirections = {
  opening: "in",
  purchase: "in",
  purchase_return_cancel: "in",
  sales_return: "in",
  sales_cancel: "in",
  adjustment_in: "in",

  sale: "out",
  purchase_return: "out",
  purchase_cancel: "out",
  sales_return_cancel: "out",
  adjustment_out: "out",
};

// Perform stock movement operations using the supplied session.
const performStockMovement = async ({
  session,
  productId,
  type,
  quantity,
  unitCost,
  note,
  performedBy,
  referenceId,
  direction,
}) => {
  // Check that the product exists and is active.
  const productFilter = {
    _id: productId,
  };

  if (
    ![
      "purchase_cancel",
      "sales_cancel",
      "sales_return_cancel",
      "purchase_return",
      "purchase_return_cancel",
    ].includes(type)
  ) {
    productFilter.isActive = true;
  }

  const product = await Product.findOne(productFilter)
    .populate("unit", "name symbol normalizedSymbol maxDecimals")
    .session(session);

  if (!product) {
    throw new ApiError(404, "Product not found or inactive.");
  }

  if (!INTERNAL_PRECISION_MOVEMENT_TYPES.has(type)) {
    assertValidQuantityForUnit(quantity, product.unit, { label: "Quantity" });
  }

  // An opening stock entry can only be recorded once per product.
  if (type === "opening") {
    const existingOpening = await StockMovement.findOne({
      product: productId,
      type: "opening",
    }).session(session);

    if (existingOpening) {
      throw new ApiError(
        409,
        "Opening stock has already been recorded for this product.",
      );
    }
  }

  // Find the current stock record.
  let stock = await Stock.findOne({
    product: productId,
  }).session(session);

  // Create an empty stock record if this is the first movement.
  if (!stock) {
    stock = new Stock({
      product: productId,
      quantity: 0,
      averageCost: 0,
    });
  }

  let movementCost = 0;

  if (direction === "in") {
    // Use the supplied cost or fall back to the product purchase price.
    movementCost = unitCost ?? product.purchasePrice;

    // Calculate weighted average cost.
    const currentValue = stock.quantity * stock.averageCost;
    const incomingValue = quantity * movementCost;
    const newQuantity = addQty(stock.quantity, quantity);

    stock.averageCost = (currentValue + incomingValue) / newQuantity;

    stock.quantity = newQuantity;
  } else {
    // Prevent stock from becoming negative.
    if (cmpQty(stock.quantity, quantity) < 0) {
      throw new ApiError(
        400,
        `Insufficient stock. Available: ${stock.quantity}, requested: ${quantity}.`,
      );
    }

    if (type === "purchase_cancel" || type === "sales_return_cancel") {
      // A purchase cancellation must reverse the original purchase cost.
      if (!Number.isFinite(unitCost) || unitCost < 0) {
        throw new ApiError(
          400,
          "A valid original unit cost is required to cancel a purchase.",
        );
      }

      const remainingQty = subQty(stock.quantity, quantity);

      if (remainingQty > 0) {
        const currentValue = stock.quantity * stock.averageCost;
        const reversedValue = quantity * unitCost;
        const rawRemainingValue = currentValue - reversedValue;
        const valueTolerance =
          Math.max(currentValue, reversedValue, 1) * Number.EPSILON * 16;
        const remainingValue =
          rawRemainingValue < 0 && rawRemainingValue >= -valueTolerance
            ? 0
            : rawRemainingValue;
        const newAverageCost = remainingValue / remainingQty;

        if (!Number.isFinite(newAverageCost) || newAverageCost < 0) {
          throw new ApiError(
            409,
            "Purchase cancellation would result in an invalid inventory value.",
          );
        }

        stock.averageCost = newAverageCost;
      }

      // Preserve the existing averageCost convention when stock reaches zero.
      stock.quantity = remainingQty;
      movementCost = unitCost;
    } else {
      // Normal outgoing movements continue using the current average cost.
      movementCost = stock.averageCost;
      stock.quantity = subQty(stock.quantity, quantity);
    }
  }

  // Save the updated stock balance.
  await stock.save({ session });

  // Determine the reference type.
  const referenceType = type.startsWith("adjustment_") ? "adjustment" : type;

  // Create permanent movement history.
  const [movement] = await StockMovement.create(
    [
      {
        product: productId,
        type,
        direction,
        quantity,
        unitCost: movementCost,
        referenceType,
        referenceId,
        note,
        performedBy,
      },
    ],
    { session },
  );

  return { stock, movement };
};

// Create a stock movement and update the stock balance.
const createStockMovement = async ({
  productId,
  type,
  quantity,
  unitCost,
  note = "",
  performedBy,
  referenceId = null,
  session: externalSession = null,
}) => {
  const direction = movementDirections[type];

  if (!direction) {
    throw new ApiError(400, "Invalid stock movement type.");
  }

  const isInternalPrecision = INTERNAL_PRECISION_MOVEMENT_TYPES.has(type);
  const isValidQty = isInternalPrecision
    ? isValidInternalQuantity(quantity)
    : isValidNewQuantity(quantity);

  if (!isValidQty) {
    throw new ApiError(
      400,
      isInternalPrecision
        ? "Quantity must be a valid positive number with at most 6 decimal places."
        : "Quantity must be a valid positive number with at most 2 decimal places.",
    );
  }

  // If another service supplied a session, reuse it.
  if (externalSession) {
    try {
      return await performStockMovement({
        session: externalSession,
        productId,
        type,
        quantity,
        unitCost,
        note,
        performedBy,
        referenceId,
        direction,
      });
    } catch (error) {
      // Handle duplicate opening stock movement.
      if (
        error.code === 11000 &&
        type === "opening" &&
        error.keyPattern?.product
      ) {
        throw new ApiError(
          409,
          "Opening stock has already been recorded for this product.",
        );
      }

      throw error;
    }
  }

  // Otherwise, create and manage our own transaction.
  const session = await mongoose.startSession();

  try {
    let result;

    await session.withTransaction(async () => {
      result = await performStockMovement({
        session,
        productId,
        type,
        quantity,
        unitCost,
        note,
        performedBy,
        referenceId,
        direction,
      });
    });

    return result;
  } catch (error) {
    // Handle duplicate opening stock movement.
    if (
      error.code === 11000 &&
      type === "opening" &&
      error.keyPattern?.product
    ) {
      throw new ApiError(
        409,
        "Opening stock has already been recorded for this product.",
      );
    }

    throw error;
  } finally {
    await session.endSession();
  }
};

module.exports = {
  createStockMovement,
};
