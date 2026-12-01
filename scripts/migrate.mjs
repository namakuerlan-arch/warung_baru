// Jalankan: npm run migrate (memakai env integrasi Supabase, atau DATABASE_URL)
import pg from "pg";
import { readdirSync, readFileSync } from "node:fs";

const url =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL_NON_POOLING ||
  process.env.POSTGRES_URL;
if (!url) throw new Error("Set DATABASE_URL / POSTGRES_URL dulu");
const clean = url.replace(/([?&])sslmode=[^&]*&?/, "$1").replace(/[?&]$/, "");
const c = new pg.Client({ connectionString: clean, ssl: { rejectUnauthorized: false } });
await c.connect();
const dir = new URL("../supabase/migrations/", import.meta.url);
for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
  console.log("→", f);
  await c.query(readFileSync(new URL(f, dir), "utf8"));
}
await c.end();
console.log("Selesai.");
