import { Pool, neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { WebSocket } from "ws";

const connectionString = process.env.DATABASE_URL;

if (connectionString) neonConfig.webSocketConstructor = WebSocket;

export const db = connectionString
  ? drizzle(new Pool({ connectionString }))
  : null;
