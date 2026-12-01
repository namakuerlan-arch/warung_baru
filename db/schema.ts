import { pgTable, text, integer, bigint, jsonb, boolean, timestamp, primaryKey, index, pgSequence } from "drizzle-orm/pg-core";

// Global change counter: every write to `records` takes the next value, so clients
// can pull "everything that changed since cursor N".
export const recSeq = pgSequence("rec_seq");

export const users = pgTable("users", {
  id: text().primaryKey(),
  nama: text().notNull().default(""),
  role: text().notNull(), // kasir | admin | manajer (owner)
  cab: text().notNull().default(""),
  email: text().notNull().default(""),
  wa: text().notNull().default(""),
  rek: text().notNull().default(""),
  gaji: bigint({ mode: "number" }).notNull().default(0),
  shift: integer().notNull().default(1), // cashier shift picklist 1-3
  pwHash: text("pw_hash").notNull(),
  fail: integer().notNull().default(0),
  blockedAt: text("blocked_at"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const sessions = pgTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    device: text().notNull().default(""),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

// Short-lived manager approvals (void/refund by a cashier needs the owner/manager password).
export const approvals = pgTable("approvals", {
  tokenHash: text("token_hash").primaryKey(),
  userId: text("user_id").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

// All shop data. `col` is the collection: p products, cu customers, s sales, e expenses,
// k cash advances, a stock audit trail, l activity log, o stock counts, meta settings.
export const records = pgTable(
  "records",
  {
    col: text().notNull(),
    id: text().notNull(),
    data: jsonb().notNull(),
    deleted: boolean().notNull().default(false),
    seq: bigint({ mode: "number" }).notNull(),
    userId: text("user_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.col, t.id] }), index("records_seq_idx").on(t.seq)],
);
