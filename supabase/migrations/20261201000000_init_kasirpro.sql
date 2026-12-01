-- Kasir Pro: skema untuk Supabase (Postgres)

CREATE SEQUENCE IF NOT EXISTS public.rec_seq INCREMENT BY 1 MINVALUE 1 START WITH 1 CACHE 1;

CREATE TABLE IF NOT EXISTS public.users (
  id          text PRIMARY KEY,
  nama        text NOT NULL DEFAULT '',
  role        text NOT NULL,
  cab         text NOT NULL DEFAULT '',
  email       text NOT NULL DEFAULT '',
  wa          text NOT NULL DEFAULT '',
  rek         text NOT NULL DEFAULT '',
  gaji        bigint NOT NULL DEFAULT 0,
  shift       integer NOT NULL DEFAULT 1,
  pw_hash     text NOT NULL,
  fail        integer NOT NULL DEFAULT 0,
  blocked_at  text,
  created_at  timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sessions (
  token_hash  text PRIMARY KEY,
  user_id     text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  device      text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON public.sessions (user_id);

CREATE TABLE IF NOT EXISTS public.approvals (
  token_hash  text PRIMARY KEY,
  user_id     text NOT NULL,
  expires_at  timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS public.records (
  col         text NOT NULL,
  id          text NOT NULL,
  data        jsonb NOT NULL,
  deleted     boolean NOT NULL DEFAULT false,
  seq         bigint NOT NULL,
  user_id     text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (col, id)
);
CREATE INDEX IF NOT EXISTS records_seq_idx ON public.records (seq);

-- Keamanan: semua akses data lewat API server (koneksi Postgres langsung / role postgres yang
-- melewati RLS). Aktifkan RLS TANPA policy supaya Supabase Data API (anon key) tidak bisa
-- membaca/menulis tabel ini sama sekali.
ALTER TABLE public.users     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.records   ENABLE ROW LEVEL SECURITY;
