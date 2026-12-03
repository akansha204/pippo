import { serve } from "@hono/node-server";
import { config } from "dotenv";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { createDatabase } from "./db/index.js";

config({ path: "../../.env" });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required to start the Pippo API");
}

const { db, pool } = createDatabase(databaseUrl);
const app = new Hono();

app.get("/health", (c) => c.json({ status: "ok", service: "pippo-api" }));
app.get("/health/database", async (c) => {
  try {
    await db.execute(sql`select 1`);
    return c.json({ status: "ok", service: "pippo-api", database: "ok" });
  } catch {
    return c.json(
      { status: "error", service: "pippo-api", database: "unavailable" },
      503,
    );
  }
});

const port = Number(process.env.API_PORT ?? 4000);
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Pippo API listening on http://localhost:${info.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void pool.end().finally(() => process.exit(0));
  });
}
