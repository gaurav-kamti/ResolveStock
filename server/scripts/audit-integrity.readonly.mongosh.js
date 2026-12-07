// READ-ONLY Phase 1b Integrity Audit for ResolveStock
// Target DB: mongodb://127.0.0.1:27017/resolvestock?replicaSet=rs0
// Strictly read-only: uses aggregate / countDocuments only (no writes, no $out, no $merge).

const runFacet = (colName, pipeline, sampleLimit = 50) => {
  const [res] = db
    .getCollection(colName)
    .aggregate([
      ...pipeline,
      {
        $facet: {
          total: [{ $count: "count" }],
          sample: [{ $limit: sampleLimit }],
        },
      },
    ])
    .toArray();
  return {
    total: res?.total?.[0]?.count ?? 0,
    sample: res?.sample ?? [],
  };
};

print("=== 1. DUPLICATE STOCK MOVEMENTS (same referenceId + type + product) ===");
const duplicateMovements = runFacet("stockmovements", [
  { $match: { referenceId: { $ne: null } } },
  {
    $group: {
      _id: {
        referenceId: "$referenceId",
        type: "$type",
        product: "$product",
      },
      count: { $sum: 1 },
      movementIds: { $push: "$_id" },
      quantities: { $push: "$quantity" },
    },
  },
  { $match: { count: { $gt: 1 } } },
]);
print(`Duplicate stock movement groups: ${duplicateMovements.total}`);
if (duplicateMovements.sample.length > 0) printjson(duplicateMovements.sample);

print("\n=== 2. NEGATIVE STOCK.QUANTITY ===");
const negativeStocks = runFacet("stocks", [
  { $match: { quantity: { $lt: 0 } } },
  { $project: { product: 1, quantity: 1, averageCost: 1 } },
]);
print(`Negative stocks: ${negativeStocks.total}`);
if (negativeStocks.sample.length > 0) printjson(negativeStocks.sample);

print("\n=== 3. ZERO OR NEGATIVE QUANTITIES ===");
const itemCollections = [
  { name: "sales", numberField: "$invoiceNumber" },
  { name: "salesreturns", numberField: "$returnNumber" },
  { name: "purchases", numberField: "$purchaseNumber" },
  { name: "purchasereturns", numberField: "$returnNumber" },
];

for (const { name, numberField } of itemCollections) {
  const badItems = runFacet(name, [
    { $unwind: "$items" },
    { $match: { "items.quantity": { $lte: 0 } } },
    {
      $project: {
        docNumber: numberField,
        status: 1,
        itemId: "$items._id",
        product: "$items.product",
        quantity: "$items.quantity",
      },
    },
  ]);
  print(`${name} (quantity <= 0): ${badItems.total}`);
  if (badItems.sample.length > 0) printjson(badItems.sample);
}

const badMovements = runFacet("stockmovements", [
  { $match: { quantity: { $lte: 0 } } },
  { $project: { product: 1, type: 1, direction: 1, quantity: 1, referenceId: 1 } },
]);
print(`stockmovements (quantity <= 0): ${badMovements.total}`);
if (badMovements.sample.length > 0) printjson(badMovements.sample);

const badMinStock = runFacet("products", [
  { $match: { minimumStockLevel: { $lt: 0 } } },
  { $project: { name: 1, sku: 1, minimumStockLevel: 1 } },
]);
print(`products (minimumStockLevel < 0): ${badMinStock.total}`);
if (badMinStock.sample.length > 0) printjson(badMinStock.sample);

print("\n=== 4. PRODUCTS WITH MOVEMENTS BUT NO STOCK DOCUMENT ===");
const movementsWithoutStock = runFacet("stockmovements", [
  {
    $group: {
      _id: "$product",
      movementCount: { $sum: 1 },
    },
  },
  {
    $lookup: {
      from: "stocks",
      localField: "_id",
      foreignField: "product",
      as: "stockDoc",
    },
  },
  { $match: { stockDoc: { $size: 0 } } },
  {
    $project: {
      product: "$_id",
      movementCount: 1,
      _id: 0,
    },
  },
]);
print(`Products with movements but no Stock doc: ${movementsWithoutStock.total}`);
if (movementsWithoutStock.sample.length > 0) printjson(movementsWithoutStock.sample);

print("\n=== 5. POSTED SALES RETURNS EXCEEDING ORIGINAL SOLD QUANTITY PER SALE ITEM ===");
const postedSalesReturnsCount = db.salesreturns.countDocuments({ status: "posted" });
const [srGroupedCountDoc] = db.salesreturns
  .aggregate([
    { $match: { status: "posted" } },
    { $unwind: "$items" },
    { $group: { _id: { sale: "$sale", saleItemId: "$items.saleItemId" } } },
    { $count: "count" },
  ])
  .toArray();
const srGroupedItemsExamined = srGroupedCountDoc?.count ?? 0;
print(
  `Sanity: ${postedSalesReturnsCount} posted sales return(s), ${srGroupedItemsExamined} grouped sale item(s) examined`,
);

const overReturnedSaleItems = runFacet("salesreturns", [
  { $match: { status: "posted" } },
  { $unwind: "$items" },
  {
    $group: {
      _id: {
        sale: "$sale",
        saleItemId: "$items.saleItemId",
      },
      totalReturned: { $sum: "$items.quantity" },
      returnNumbers: { $addToSet: "$returnNumber" },
    },
  },
  {
    $lookup: {
      from: "sales",
      localField: "_id.sale",
      foreignField: "_id",
      as: "saleDoc",
    },
  },
  { $unwind: "$saleDoc" },
  {
    $project: {
      saleId: "$_id.sale",
      invoiceNumber: "$saleDoc.invoiceNumber",
      saleItemId: "$_id.saleItemId",
      totalReturned: 1,
      returnNumbers: 1,
      matchedSaleItem: {
        $filter: {
          input: "$saleDoc.items",
          as: "si",
          cond: { $eq: ["$$si._id", "$_id.saleItemId"] },
        },
      },
    },
  },
  { $unwind: "$matchedSaleItem" },
  {
    $addFields: {
      soldQuantity: "$matchedSaleItem.quantity",
      excess: { $subtract: ["$totalReturned", "$matchedSaleItem.quantity"] },
    },
  },
  { $match: { $expr: { $gt: ["$excess", 1e-9] } } },
  {
    $project: {
      saleId: 1,
      invoiceNumber: 1,
      saleItemId: 1,
      soldQuantity: 1,
      totalReturned: 1,
      excess: 1,
      returnNumbers: 1,
    },
  },
]);
print(`Over-returned sale items (excess > 1e-9): ${overReturnedSaleItems.total}`);
if (overReturnedSaleItems.sample.length > 0) printjson(overReturnedSaleItems.sample);
