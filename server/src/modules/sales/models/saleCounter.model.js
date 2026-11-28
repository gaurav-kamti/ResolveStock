const mongoose = require("mongoose");

const saleCounterSchema = new mongoose.Schema(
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

const SaleCounter = mongoose.model("SaleCounter", saleCounterSchema);

module.exports = SaleCounter;
