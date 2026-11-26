import { createPrismaClient } from "@lomi/db";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { createEnqueue } from "./enqueue.js";

const prisma = createPrismaClient(config.databaseUrl);
const { enqueue, close } = createEnqueue(config.redisUrl, (m) => console.warn(`[api] ${m}`));
const app = createApp({ prisma, enqueue, maxUploadBytes: config.maxUploadBytes });

const server = app.listen(config.port, () => console.log(`[api] listening on :${config.port}`));

async function shutdown() {
  server.close();
  await close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
