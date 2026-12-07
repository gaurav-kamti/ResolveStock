const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

describe("MongoMemoryReplSet smoke test", () => {
  let replSet;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    await mongoose.connect(replSet.getUri());
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
    if (replSet) {
      await replSet.stop();
    }
  });

  test("supports replica-set transactions", async () => {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await mongoose.connection.db
          .collection("smoke")
          .insertOne({ ok: true }, { session });
      });
    } finally {
      await session.endSession();
    }

    const count = await mongoose.connection.db
      .collection("smoke")
      .countDocuments({});
    expect(count).toBe(1);
  });
});
