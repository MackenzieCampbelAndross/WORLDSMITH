-- Replay protection for signed local-worker requests.
-- Run after supabase/ops-worker-lifecycle.sql. Idempotent.
--
-- Every signed worker request carries a unique nonce. The gateway inserts it
-- before acting on the request; the primary key makes a second use of the same
-- signature fail, so a captured request cannot be replayed inside its timestamp
-- window even when the deployment spreads requests across instances.

create table if not exists public.worker_nonces (
  nonce text primary key,
  seen_at timestamptz not null default now()
);

create index if not exists worker_nonces_seen_idx on public.worker_nonces (seen_at);

alter table public.worker_nonces enable row level security;

-- No client or staff policies: only the service role (used by the gateway)
-- touches this table.
revoke all on public.worker_nonces from anon, authenticated;
