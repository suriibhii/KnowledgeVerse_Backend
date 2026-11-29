import { NodePgDatabase, drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { schema } from "../shared/db/schema.js";
import { env } from "../config/env.js";

const connectionString = env.POSTGRES_DB_URL || process.env.POSTGRES_DB_URL || "";
const isRemoteDb = connectionString.includes("supabase.co") || connectionString.includes("pooler.supabase.com");

const pool = new pg.Pool({
    connectionString: connectionString || undefined,
    ssl: isRemoteDb ? { rejectUnauthorized: false } : undefined,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 8000,
});

pool.on("error", (err) => {
    console.warn("⚠️ [Postgres Pool Warning]:", err?.message || err);
});

export const drizzleClient: NodePgDatabase<typeof schema> = drizzle(pool, { schema });