const mongoose = require("mongoose");

const salesReturnCounterSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      required: true,
    },

    sequence: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    versionKey: false,
  },
);

const SalesReturnCounter = mongoose.model(
  "SalesReturnCounter",
  salesReturnCounterSchema,
);

module.exports = SalesReturnCounter;
