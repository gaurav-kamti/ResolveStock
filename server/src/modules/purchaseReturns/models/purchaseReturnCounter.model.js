const mongoose = require("mongoose");

const purchaseReturnCounterSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      unique: true,
      default: "purchase_return",
    },

    sequence: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
  },
);

const PurchaseReturnCounter = mongoose.model(
  "PurchaseReturnCounter",
  purchaseReturnCounterSchema,
);

module.exports = PurchaseReturnCounter;
