import { after, before, beforeEach } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import mongoose from "mongoose";

/** Gives the test file its own empty database. Set MONGOMS_SYSTEM_BINARY to use a mongod that is already on the machine. */
export function useDatabase() {
  let server: MongoMemoryServer;
  before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri("test"));
    await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
  });
  beforeEach(async () => {
    await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  });
  after(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
}
