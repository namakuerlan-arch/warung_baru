// Shared server logic for Kasir Pro: auth, users, sync.
import pg from "pg";
import { createHash, randomBytes, randomInt, scrypt as _scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(_scrypt);
export const MAXF = 3; // wrong passwords before an account is blocked
const SESSION_DAYS = 60;
const LOCK = 7461; // advisory lock id serialising all writes to `records`
const ROLES = ["kasir", "admin", "manajer"];
const COLS = ["p", "cu", "s", "e", "k", "a", "l", "o", "meta"];
const DELTA = { p: "st", cu: "pt" }; // numeric fields merged as deltas (stock, points)
const MAX_REC = 400_000; // bytes per record (product photos are ~10–30 KB)

// Supabase Postgres via pooler (Transaction mode, port 6543) — cocok untuk serverless Vercel.
// Pool disimpan di globalThis supaya dipakai ulang antar invocation yang "hangat".
function pool() {
  if (!globalThis.__kasirPool) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) throw new Error("DATABASE_URL belum diatur");
    // sslmode di URL dibuang; SSL diatur eksplisit di bawah (sertifikat pooler Supabase bukan CA publik)
    const clean = url.replace(/([?&])sslmode=[^&]*&?/, "$1").replace(/[?&]$/, "");
    globalThis.__kasirPool = new pg.Pool({
      connectionString: clean,
      ssl: /localhost|127\.0\.0\.1/.test(clean) ? false : { rejectUnauthorized: false },
      max: 3,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
    });
    globalThis.__kasirPool.on("error", (e) => console.error("pg pool error", e.message));
  }
  return globalThis.__kasirPool;
}

export async function q(text, params = []) {
  return (await pool().query(text, params)).rows;
}
export async function tx(fn) {
  const c = await pool().connect();
  try {
    await c.query("BEGIN");
    const r = await fn((t, p = []) => c.query(t, p).then((x) => x.rows));
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// ---------- HTTP helpers ----------
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};
export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS } });
export const preflight = () => new Response(null, { status: 204, headers: CORS });
export class HttpError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.extra = extra;
  }
}
export const fail = (status, code, extra) => {
  throw new HttpError(status, code, extra);
};
export function handler(routes) {
  return async (req) => {
    if (req.method === "OPTIONS") return preflight();
    const action = new URL(req.url).pathname.split("/").pop();
    const fn = routes[action];
    if (!fn) return json({ error: "not_found" }, 404);
    try {
      let body = {};
      if (req.method === "POST") {
        try {
          body = await req.json();
        } catch {
          fail(400, "bad_body");
        }
        if (!body || typeof body !== "object") fail(400, "bad_body");
      }
      return json(await fn(body, req));
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
      console.error(e);
      return json({ error: "server" }, 500);
    }
  };
}

// ---------- crypto ----------
const sha = (s) => createHash("sha256").update(s).digest("hex");
export async function hashPw(pw) {
  const salt = randomBytes(16);
  const h = await scrypt(String(pw), salt, 32);
  return `s1$${salt.toString("base64")}$${h.toString("base64")}`;
}
export async function checkPw(pw, stored) {
  const [v, salt, h] = String(stored || "").split("$");
  if (v !== "s1" || !salt || !h) return false;
  const got = await scrypt(String(pw ?? ""), Buffer.from(salt, "base64"), 32);
  const want = Buffer.from(h, "base64");
  return want.length === got.length && timingSafeEqual(got, want);
}
const CH = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
export const randomPw = (n = 10) => Array.from({ length: n }, () => CH[randomInt(CH.length)]).join("");
export const ts = () => new Date().toISOString().slice(0, 16).replace("T", " ");
const rid = () => Date.now().toString(36) + randomBytes(3).toString("hex");

// ---------- validation ----------
const str = (v, max = 120) => String(v ?? "").trim().slice(0, max);
export const validId = (id) => typeof id === "string" && /^[A-Za-z0-9._@-]{1,40}$/.test(id);
export function pwOk(pw) {
  if (typeof pw !== "string" || pw.length < 4 || pw.length > 200) fail(400, "weak_password");
}
const emailOk = (e) => e === "" || (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200);

// ---------- users & sessions ----------
export const publicUser = (u, full) =>
  full
    ? { id: u.id, nama: u.nama, role: u.role, cab: u.cab, email: u.email, wa: u.wa, rek: u.rek, gaji: Number(u.gaji) || 0, shift: [1, 2, 3].includes(Number(u.shift)) ? Number(u.shift) : 1, blk: u.blocked_at || null, fail: u.fail }
    : { id: u.id, nama: u.nama, role: u.role, cab: u.cab };

export async function newSession(run, userId, device) {
  const tok = randomBytes(32).toString("base64url");
  await run(
    `INSERT INTO sessions (token_hash, user_id, expires_at, device) VALUES ($1,$2, now() + interval '${SESSION_DAYS} days', $3)`,
    [sha(tok), userId, str(device, 200)],
  );
  return tok;
}

export async function auth(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.get("authorization") || "");
  if (!m) fail(401, "no_session");
  const [s] = await q(
    `SELECT s.token_hash, s.last_seen, u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha(m[1])],
  );
  if (!s) fail(401, "no_session");
  if (s.blocked_at) fail(401, "blocked");
  if (Date.now() - new Date(s.last_seen).getTime() > 60_000)
    await q(`UPDATE sessions SET last_seen = now(), expires_at = now() + interval '${SESSION_DAYS} days' WHERE token_hash = $1`, [s.token_hash]);
  return s;
}

// Append an activity-log record (visible to the owner on every device).
async function logRec(run, userId, text) {
  const id = "L" + rid();
  await run(`INSERT INTO records (col, id, data, seq, user_id) VALUES ('l', $1, $2, nextval('rec_seq'), $3)`, [
    id,
    JSON.stringify({ id, t: ts(), u: userId, a: text }),
    userId,
  ]);
}
const lock = (run) => run(`SELECT pg_advisory_xact_lock(${LOCK})`);

export async function hasUsers() {
  const [r] = await q(`SELECT count(*)::int AS n FROM users`);
  return r.n > 0;
}

// First run: create the owner account (and optionally legacy users from this device).
export async function setup(b) {
  const id = str(b.id, 40), email = str(b.email, 200).toLowerCase();
  if (!validId(id)) fail(400, "bad_id");
  if (!email || !emailOk(email)) fail(400, "bad_email");
  pwOk(b.pw);
  const legacy = Array.isArray(b.users) ? b.users.slice(0, 200) : [];
  const hashes = await Promise.all(legacy.map((u) => (u && validId(u.id) && typeof u.pw === "string" && u.pw.length ? hashPw(u.pw) : null)));
  const ownerHash = await hashPw(b.pw);
  return tx(async (run) => {
    await lock(run);
    const [c] = await run(`SELECT count(*)::int AS n FROM users`);
    if (c.n > 0) fail(409, "already_setup");
    await run(`INSERT INTO users (id, nama, role, cab, email, pw_hash) VALUES ($1,$2,'manajer',$3,$4,$5)`, [
      id,
      str(b.nama) || "Owner",
      str(b.cab) || "Pusat",
      email,
      ownerHash,
    ]);
    let n = 0;
    for (let i = 0; i < legacy.length; i++) {
      const u = legacy[i];
      if (!hashes[i] || u.id === id) continue;
      await run(
        `INSERT INTO users (id, nama, role, cab, email, wa, rek, gaji, pw_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
        [u.id, str(u.nama), ROLES.includes(u.role) ? u.role : "kasir", str(u.cab), emailOk(str(u.email, 200)) ? str(u.email, 200) : "", str(u.wa), str(u.rek), Math.max(0, Math.round(+u.gaji || 0)), hashes[i]],
      );
      n++;
    }
    const meta = { c: ["Makanan", "Minuman", "Paket"], v: [], cfg: { ppn: 11, svc: 0, cab: [str(b.cab) || "Pusat"], pm: ["Tunai", "QR", "Debit", "Kredit", "Transfer", "Hutang"] } };
    await run(`INSERT INTO records (col, id, data, seq, user_id) VALUES ('meta','m',$1, nextval('rec_seq'), $2) ON CONFLICT DO NOTHING`, [
      JSON.stringify(meta),
      id,
    ]);
    await logRec(run, id, `Setup server (owner ${id}, ${n} user diimpor)`);
    const tok = await newSession(run, id, b.device);
    const [u] = await run(`SELECT * FROM users WHERE id = $1`, [id]);
    return { tok, user: publicUser(u, true) };
  });
}

export async function login(b) {
  const id = str(b.id, 40);
  const [u] = await q(`SELECT * FROM users WHERE id = $1`, [id]);
  if (!u) fail(401, "wrong", { left: null });
  if (u.blocked_at) fail(403, "blocked", { owner: u.role === "manajer" });
  const ok = await checkPw(b.pw, u.pw_hash);
  return tx(async (run) => {
    await lock(run);
    if (!ok) {
      const [r] = await run(
        `UPDATE users SET fail = fail + 1, blocked_at = CASE WHEN fail + 1 >= ${MAXF} THEN $2 ELSE blocked_at END WHERE id = $1 RETURNING fail, blocked_at`,
        [id, ts()],
      );
      if (r.blocked_at) {
        await run(`DELETE FROM sessions WHERE user_id = $1`, [id]);
        await logRec(run, id, `Akun diblokir: ${r.fail}x salah password`);
        return { __err: [403, "blocked", { owner: u.role === "manajer", now: true }] };
      }
      await logRec(run, id, `Login gagal (${r.fail}/${MAXF})`);
      return { __err: [401, "wrong", { left: MAXF - r.fail }] };
    }
    await run(`UPDATE users SET fail = 0 WHERE id = $1`, [id]);
    await logRec(run, id, "Login");
    const tok = await newSession(run, id, b.device);
    return { tok, user: publicUser(u, u.role === "manajer") };
  }).then((r) => {
    if (r.__err) fail(...r.__err);
    return r;
  });
}

export async function logout(b, req) {
  const s = await auth(req);
  await tx(async (run) => {
    await lock(run);
    await run(`DELETE FROM sessions WHERE token_hash = $1`, [s.token_hash]);
    await logRec(run, s.id, "Logout");
  });
  return { ok: true };
}

const mask = (e) => e.replace(/^(.)(.*)(.@)/, (m, a, b, c) => a + "*".repeat(Math.min(b.length, 6)) + c);

// Owner forgot password / is blocked: random new password goes to the owner's email.
export async function resetOwner(b) {
  const key = process.env.RESEND_API_KEY;
  if (!key) fail(500, "email_not_configured");
  const id = str(b.id, 40);
  const [u] = await q(`SELECT * FROM users WHERE id = $1`, [id]);
  if (!u || u.role !== "manajer") fail(400, "not_owner");
  if (!u.email) fail(400, "no_email");
  const pw = randomPw();
  const from = process.env.RESEND_FROM || "Kasir Pro <onboarding@resend.dev>";
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [u.email],
      subject: "Kasir Pro — Password baru / New password",
      text:
        `Password akun owner "${u.id}" telah direset.\nPassword baru: ${pw}\n\n` +
        `The password for owner account "${u.id}" has been reset.\nNew password: ${pw}\n\n` +
        `Segera login dan ganti password di menu Profil. / Log in and change it in Profile.`,
      html:
        `<p>Password akun owner <b>${u.id}</b> telah direset.<br>The password for owner account <b>${u.id}</b> has been reset.</p>` +
        `<p style="font-size:20px"><b>${pw}</b></p><p>Segera login dan ganti password di menu Profil.<br>Log in and change it in Profile.</p>`,
    }),
  });
  if (!r.ok) {
    console.error("Resend error", r.status, await r.text());
    fail(502, "email_failed");
  }
  const h = await hashPw(pw);
  await tx(async (run) => {
    await lock(run);
    await run(`UPDATE users SET pw_hash = $2, fail = 0, blocked_at = NULL WHERE id = $1`, [id, h]);
    await run(`DELETE FROM sessions WHERE user_id = $1`, [id]);
    await logRec(run, id, `Reset password via email (${mask(u.email)})`);
  });
  return { ok: true, to: mask(u.email) };
}

export async function changePassword(b, req) {
  const s = await auth(req);
  if (!(await checkPw(b.old, s.pw_hash))) fail(400, "wrong_old");
  pwOk(b.pw);
  const h = await hashPw(b.pw);
  await tx(async (run) => {
    await lock(run);
    await run(`UPDATE users SET pw_hash = $2 WHERE id = $1`, [s.id, h]);
    await run(`DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2`, [s.id, s.token_hash]);
    await logRec(run, s.id, "Ganti password");
  });
  return { ok: true };
}

// Owner-only user management: save, reset password, unblock.
export async function manageUsers(b, req) {
  const s = await auth(req);
  if (s.role !== "manajer") fail(403, "forbidden");
  if (b.op === "save") {
    const u = b.user || {};
    const id = str(u.id, 40);
    if (!validId(id)) fail(400, "bad_id");
    const role = ROLES.includes(u.role) ? u.role : "kasir";
    const email = str(u.email, 200).toLowerCase();
    if (!emailOk(email)) fail(400, "bad_email");
    if (u.pw) pwOk(u.pw);
    const h = u.pw ? await hashPw(u.pw) : null;
    return tx(async (run) => {
      await lock(run);
      const [ex] = await run(`SELECT * FROM users WHERE id = $1`, [id]);
      if (!ex && !h) fail(400, "password_required");
      if (ex && ex.role === "manajer" && role !== "manajer") {
        const [c] = await run(`SELECT count(*)::int AS n FROM users WHERE role = 'manajer'`);
        if (c.n <= 1) fail(400, "last_owner");
      }
      const vals = [id, str(u.nama), role, str(u.cab), email, str(u.wa), str(u.rek), Math.max(0, Math.round(+u.gaji || 0)), [1, 2, 3].includes(+u.shift) ? +u.shift : ex ? ex.shift : 1];
      if (ex) {
        await run(`UPDATE users SET nama=$2, role=$3, cab=$4, email=$5, wa=$6, rek=$7, gaji=$8, shift=$9 WHERE id=$1`, vals);
        if (h) {
          await run(`UPDATE users SET pw_hash=$2 WHERE id=$1`, [id, h]);
          if (id !== s.id) await run(`DELETE FROM sessions WHERE user_id=$1`, [id]);
        }
      } else await run(`INSERT INTO users (id,nama,role,cab,email,wa,rek,gaji,shift,pw_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [...vals, h]);
      await logRec(run, s.id, `Simpan user ${id}`);
      return { ok: true };
    });
  }
  if (b.op === "reset") {
    pwOk(b.pw);
    const h = await hashPw(b.pw);
    return tx(async (run) => {
      await lock(run);
      const all = await run(`SELECT id FROM users WHERE role <> 'manajer'`);
      const ids = b.id === "*" ? all.map((r) => r.id) : all.map((r) => r.id).filter((x) => x === b.id);
      if (!ids.length) fail(400, "no_users");
      await run(`UPDATE users SET pw_hash=$2, fail=0, blocked_at=NULL WHERE id = ANY($1)`, [ids, h]);
      await run(`DELETE FROM sessions WHERE user_id = ANY($1)`, [ids]);
      for (const id of ids) await logRec(run, s.id, `Reset password ${id}`);
      return { ok: true, n: ids.length };
    });
  }
  if (b.op === "del") {
    const id = str(b.id, 40);
    if (!validId(id)) fail(400, "bad_id");
    if (id === s.id) fail(400, "cant_delete_self");
    return tx(async (run) => {
      await lock(run);
      const [u] = await run(`SELECT id, role FROM users WHERE id=$1`, [id]);
      if (!u) fail(404, "no_user");
      if (u.role === "manajer") {
        const [c] = await run(`SELECT count(*)::int AS n FROM users WHERE role = 'manajer'`);
        if (c.n <= 1) fail(400, "last_owner");
      }
      await run(`DELETE FROM sessions WHERE user_id=$1`, [id]);
      await run(`DELETE FROM users WHERE id=$1`, [id]);
      await logRec(run, s.id, `Hapus user ${id}`);
      return { ok: true };
    });
  }
  if (b.op === "unblock") {
    return tx(async (run) => {
      await lock(run);
      const [u] = await run(`SELECT role FROM users WHERE id=$1`, [str(b.id, 40)]);
      if (!u || u.role === "manajer") fail(400, "forbidden");
      await run(`UPDATE users SET fail=0, blocked_at=NULL WHERE id=$1`, [str(b.id, 40)]);
      await logRec(run, s.id, `Buka blokir ${str(b.id, 40)}`);
      return { ok: true };
    });
  }
  fail(400, "bad_op");
}

// Manager/owner password check (void/refund, restore). Returns a one-time approval token.
export async function verifyManager(b, req) {
  const s = await auth(req);
  const mgrs = await q(`SELECT id, pw_hash FROM users WHERE role='manajer' AND blocked_at IS NULL`);
  for (const m of mgrs)
    if (await checkPw(b.pw, m.pw_hash)) {
      const tok = randomBytes(24).toString("base64url");
      await q(`DELETE FROM approvals WHERE expires_at < now()`);
      await q(`INSERT INTO approvals (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '10 minutes')`, [sha(tok), m.id]);
      return { ok: true, ap: tok, by: m.id };
    }
  fail(403, "denied");
}

// ---------- sync ----------
// Which rows a role may read.
function visibleSql(role, uid, alias = "") {
  const a = alias ? alias + "." : "";
  if (role === "manajer") return { sql: "TRUE", p: [] };
  if (role === "admin") return { sql: `${a}col NOT IN ('k','l')`, p: [] };
  return {
    sql: `(${a}col IN ('p','cu','meta') OR (${a}col IN ('s','e') AND ${a}data->>'u' = $UID))`,
    p: [uid],
  };
}
const canSee = (role, uid, col, data) =>
  role === "manajer" ? true : role === "admin" ? !["k", "l"].includes(col) : ["p", "cu", "meta"].includes(col) || (["s", "e"].includes(col) && data?.u === uid);

function allowed(role, col, kind) {
  if (role === "manajer") return true;
  const staff = role === "admin";
  if (kind === "insert") return ["s", "e", "a", "l"].includes(col) || (staff && ["p", "cu", "o", "meta"].includes(col));
  if (kind === "update") return ["p", "cu"].includes(col) || (staff && ["s", "o", "meta"].includes(col)) || col === "s";
  if (kind === "delete") return staff && col === "p";
  return false;
}

export async function sync(b, req) {
  const s = await auth(req);
  const role = s.role, uid = s.id;
  const ch = Array.isArray(b.ch) ? b.ch.slice(0, 3000) : [];
  const cur = Math.max(0, Math.floor(+b.cur || 0));
  const touched = new Set();
  const rejected = [];

  if (ch.length) {
    let approved = false;
    if (b.ap && role === "kasir") {
      const r = await q(`DELETE FROM approvals WHERE token_hash=$1 AND expires_at > now() RETURNING user_id`, [sha(String(b.ap))]);
      approved = r.length > 0;
    }
    await tx(async (run) => {
      await lock(run);
      let saleNo = null;
      for (const c of ch) {
        if (!c || !COLS.includes(c.c) || typeof c.id !== "string" || !c.id || c.id.length > 80) continue;
        const key = c.c + "|" + c.id;
        touched.add(key);
        const [ex] = await run(`SELECT data, deleted FROM records WHERE col=$1 AND id=$2 FOR UPDATE`, [c.c, c.id]);
        const live = ex && !ex.deleted;
        if (c.del) {
          if (!live) continue;
          if (!allowed(role, c.c, "delete")) {
            rejected.push(key);
            continue;
          }
          await run(`UPDATE records SET deleted=true, seq=nextval('rec_seq'), user_id=$3, updated_at=now() WHERE col=$1 AND id=$2`, [c.c, c.id, uid]);
          continue;
        }
        let d = c.d;
        if (!d || typeof d !== "object" || Array.isArray(d)) continue;
        if (JSON.stringify(d).length > MAX_REC) {
          rejected.push(key);
          continue;
        }
        if (live && c.ins) continue; // insert-only (merging old device data): keep server copy
        const f = DELTA[c.c];
        if (live) {
          if (!allowed(role, c.c, "update")) {
            rejected.push(key);
            continue;
          }
          if (c.c === "s" && role === "kasir") {
            // cashiers may only void/refund their sale, and only with manager approval
            if (!approved || d.st !== "void") {
              rejected.push(key);
              continue;
            }
            d = { ...ex.data, st: "void", r: str(d.r, 200) };
          } else if (f && role === "kasir") {
            // cashiers can only move stock / points, not edit products or customers
            if (c.b == null || !Number.isFinite(+d[f])) {
              rejected.push(key);
              continue;
            }
            d = { ...ex.data, [f]: (+ex.data[f] || 0) + (+d[f] - +c.b) };
          } else if (f && c.b != null && Number.isFinite(+d[f]) && Number.isFinite(+c.b)) {
            d = { ...d, [f]: (+ex.data[f] || 0) + (+d[f] - +c.b) };
          }
          if (c.c === "s" && ex.data.no != null) d = { ...d, no: ex.data.no };
        } else {
          if (!allowed(role, c.c, "insert")) {
            rejected.push(key);
            continue;
          }
          if (role !== "manajer" && ["s", "e", "a", "l"].includes(c.c)) d = { ...d, u: uid };
          if (c.c === "s" && !(Number.isInteger(d.no) && d.no > 0)) {
            if (saleNo == null) {
              const [m] = await run(`SELECT coalesce(max((data->>'no')::bigint),0) AS n FROM records WHERE col='s' AND data->>'no' ~ '^[0-9]+$'`);
              saleNo = Number(m.n);
            }
            d = { ...d, no: ++saleNo };
          } else if (c.c === "s" && saleNo != null) saleNo = Math.max(saleNo, d.no);
        }
        if (c.c === "meta") {
          d = { ...d };
          delete d.id;
        } else d = { ...d, id: c.id };
        await run(
          `INSERT INTO records (col,id,data,deleted,seq,user_id,updated_at) VALUES ($1,$2,$3,false,nextval('rec_seq'),$4,now())
           ON CONFLICT (col,id) DO UPDATE SET data=EXCLUDED.data, deleted=false, seq=EXCLUDED.seq, user_id=EXCLUDED.user_id, updated_at=now()`,
          [c.c, c.id, JSON.stringify(d), uid],
        );
      }
    });
  }

  // Pull: everything visible that changed after the client's cursor, plus the
  // final state of every row the client just sent (so rejected edits roll back).
  const [mx] = await q(`SELECT coalesce(max(seq),0)::bigint AS m FROM records`);
  const cmax = Number(mx.m);
  const vis = visibleSql(role, uid);
  const LIMIT = 2500;
  const params = [cur, cmax, ...vis.p];
  const visSql = vis.sql.replace(/\$UID/g, "$3");
  const rows = await q(
    `SELECT col, id, data, deleted, seq FROM records WHERE seq > $1 AND seq <= $2 AND ${visSql} ORDER BY seq LIMIT ${LIMIT + 1}`,
    params,
  );
  const more = rows.length > LIMIT;
  if (more) rows.length = LIMIT;
  const seen = new Set(rows.map((r) => r.col + "|" + r.id));
  const extraKeys = [...touched].filter((k) => !seen.has(k));
  if (extraKeys.length) {
    const cols = extraKeys.map((k) => k.split("|")[0]);
    const ids = extraKeys.map((k) => k.slice(k.indexOf("|") + 1));
    const ex = await q(
      `SELECT r.col, r.id, r.data, r.deleted, r.seq FROM records r JOIN unnest($1::text[], $2::text[]) AS k(col,id) ON r.col=k.col AND r.id=k.id`,
      [cols, ids],
    );
    for (const r of ex) if (canSee(role, uid, r.col, r.data)) rows.push(r);
  }
  const users = await q(`SELECT * FROM users ORDER BY created_at, id`);
  const out = {
    cur: more ? Number(rows[LIMIT - 1].seq) : cmax,
    more,
    rows: rows.map((r) => (r.deleted ? { c: r.col, id: r.id, del: 1 } : { c: r.col, id: r.id, d: r.data })),
    rej: rejected,
    u: users.map((u) => publicUser(u, role === "manajer")),
    me: publicUser(users.find((u) => u.id === uid) || s, true),
  };
  if (role === "manajer") {
    const on = await q(`SELECT user_id, max(last_seen) AS t FROM sessions WHERE expires_at > now() GROUP BY user_id`);
    out.on = Object.fromEntries(on.map((r) => [r.user_id, new Date(r.t).toISOString()]));
  }
  return out;
}
