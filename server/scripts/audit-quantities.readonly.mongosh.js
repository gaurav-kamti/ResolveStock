// READ-ONLY Phase 1b Data Audit for ResolveStock
// Target DB: mongodb://127.0.0.1:27017/resolvestock?replicaSet=rs0
// Strictly read-only: uses aggregate / countDocuments only (no writes, no $out, no $merge).

const moreThanDecimalsExpr = (fieldPath, decimals) => {
  const factor = Math.pow(10, decimals);
  return {
    $gt: [
      {
        $abs: {
          $subtract: [
            { $multiply: [fieldPath, factor] },
            { $round: [{ $multiply: [fieldPath, factor] }, 0] },
          ],
        },
      },
      1e-6,
    ],
  };
};

const floatNoiseExpr = (fieldPath) => ({
  $ne: [fieldPath, { $round: [fieldPath, 6] }],
});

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

const itemCollections = [
  { name: "sales", numberField: "$invoiceNumber" },
  { name: "salesreturns", numberField: "$returnNumber" },
  { name: "purchases", numberField: "$purchaseNumber" },
  { name: "purchasereturns", numberField: "$returnNumber" },
];

print("=== 0. COLLECTION COUNTS ===");
for (const col of [
  "sales",
  "salesreturns",
  "purchases",
  "purchasereturns",
  "stockmovements",
  "stocks",
  "products",
]) {
  print(`${col}: ${db.getCollection(col).countDocuments({})}`);
}

print("\n=== (a) QUANTITIES WITH MORE THAN 6 DECIMALS ===");
for (const { name, numberField } of itemCollections) {
  const { total, sample } = runFacet(name, [
    { $unwind: "$items" },
    { $match: { $expr: moreThanDecimalsExpr("$items.quantity", 6) } },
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
  print(`${name} (>6 decimals): ${total} match(es)`);
  if (sample.length > 0) printjson(sample);
}

const smGt6 = runFacet("stockmovements", [
  { $match: { $expr: moreThanDecimalsExpr("$quantity", 6) } },
  { $project: { product: 1, type: 1, direction: 1, quantity: 1, referenceId: 1 } },
]);
print(`stockmovements (>6 decimals): ${smGt6.total} match(es)`);
if (smGt6.sample.length > 0) printjson(smGt6.sample);

const stocksGt6 = runFacet("stocks", [
  { $match: { $expr: moreThanDecimalsExpr("$quantity", 6) } },
  { $project: { product: 1, quantity: 1 } },
]);
print(`stocks (>6 decimals): ${stocksGt6.total} match(es)`);
if (stocksGt6.sample.length > 0) printjson(stocksGt6.sample);

const productsGt6 = runFacet("products", [
  { $match: { $expr: moreThanDecimalsExpr("$minimumStockLevel", 6) } },
  { $project: { name: 1, sku: 1, minimumStockLevel: 1 } },
]);
print(`products.minimumStockLevel (>6 decimals): ${productsGt6.total} match(es)`);
if (productsGt6.sample.length > 0) printjson(productsGt6.sample);

print("\n=== (b) QUANTITIES WITH MORE THAN 2 DECIMALS ===");
for (const { name, numberField } of itemCollections) {
  const { total, sample } = runFacet(
    name,
    [
      { $unwind: "$items" },
      { $match: { $expr: moreThanDecimalsExpr("$items.quantity", 2) } },
      {
        $project: {
          docNumber: numberField,
          status: 1,
          itemId: "$items._id",
          product: "$items.product",
          quantity: "$items.quantity",
        },
      },
    ],
    100,
  );
  print(`${name} (>2 decimals): ${total} match(es)`);
  if (sample.length > 0) printjson(sample);
}

const smGt2 = runFacet(
  "stockmovements",
  [
    { $match: { $expr: moreThanDecimalsExpr("$quantity", 2) } },
    { $project: { product: 1, type: 1, direction: 1, quantity: 1, referenceId: 1 } },
  ],
  100,
);
print(`stockmovements (>2 decimals): ${smGt2.total} match(es)`);
if (smGt2.sample.length > 0) printjson(smGt2.sample);

const stocksGt2 = runFacet(
  "stocks",
  [
    { $match: { $expr: moreThanDecimalsExpr("$quantity", 2) } },
    { $project: { product: 1, quantity: 1 } },
  ],
  100,
);
print(`stocks (>2 decimals): ${stocksGt2.total} match(es)`);
if (stocksGt2.sample.length > 0) printjson(stocksGt2.sample);

const productsGt2 = runFacet(
  "products",
  [
    { $match: { $expr: moreThanDecimalsExpr("$minimumStockLevel", 2) } },
    { $project: { name: 1, sku: 1, minimumStockLevel: 1 } },
  ],
  100,
);
print(`products.minimumStockLevel (>2 decimals): ${productsGt2.total} match(es)`);
if (productsGt2.sample.length > 0) printjson(productsGt2.sample);

print("\n=== (c) STOCK.QUANTITY VS SUM OF STOCKMOVEMENT IN/OUT PER PRODUCT ===");
const stockVsMovements = runFacet("stocks", [
  {
    $lookup: {
      from: "stockmovements",
      localField: "product",
      foreignField: "product",
      as: "movements",
    },
  },
  {
    $project: {
      product: 1,
      stockQuantity: "$quantity",
      movementNet: {
        $sum: {
          $map: {
            input: "$movements",
            as: "m",
            in: {
              $cond: [
                { $eq: ["$$m.direction", "in"] },
                "$$m.quantity",
                { $multiply: ["$$m.quantity", -1] },
              ],
            },
          },
        },
      },
      movementCount: { $size: "$movements" },
    },
  },
  {
    $addFields: {
      diff: { $subtract: ["$stockQuantity", "$movementNet"] },
    },
  },
  {
    $match: {
      $expr: { $gt: [{ $abs: "$diff" }, 1e-9] },
    },
  },
]);
print(`Stock vs StockMovement mismatches (|diff| > 1e-9): ${stockVsMovements.total}`);
if (stockVsMovements.sample.length > 0) printjson(stockVsMovements.sample);

print("\n=== (d) STOCK BALANCES WITH FLOAT NOISE (quantity != round(quantity, 6)) ===");
const stockFloatNoise = runFacet("stocks", [
  { $match: { $expr: floatNoiseExpr("$quantity") } },
  {
    $project: {
      product: 1,
      quantity: 1,
      rounded6: { $round: ["$quantity", 6] },
      noise: { $subtract: ["$quantity", { $round: ["$quantity", 6] }] },
    },
  },
]);
print(`stocks with float noise: ${stockFloatNoise.total}`);
if (stockFloatNoise.sample.length > 0) printjson(stockFloatNoise.sample);
