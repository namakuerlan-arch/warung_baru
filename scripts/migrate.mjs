// Jalankan: DATABASE_URL="postgresql://..." npm run migrate
import pg from "pg";
import { readdirSync, readFileSync } from "node:fs";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("Set DATABASE_URL dulu");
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
