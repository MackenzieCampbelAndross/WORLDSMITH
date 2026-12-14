-- Creston Labs billing: quotes and invoices for reconstructed worlds.
-- Run after supabase/ops-worker-lifecycle.sql. Idempotent.

create table if not exists public.quotes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  version integer not null default 1,
  currency text not null default 'INR',
  status text not null default 'draft' check (status in ('draft','sent','accepted','declined','expired')),
  subtotal_cents integer not null default 0 check (subtotal_cents >= 0),
  tax_cents integer not null default 0 check (tax_cents >= 0),
  total_cents integer not null default 0 check (total_cents >= 0),
  deposit_cents integer not null default 0 check (deposit_cents >= 0),
  line_items jsonb not null default '[]'::jsonb,
  basis jsonb not null default '{}'::jsonb,
  rate_card_version text not null default '',
  issued_by uuid references public.profiles (id) on delete set null,
  issued_at timestamptz,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, version)
);

create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  quote_id uuid references public.quotes (id) on delete set null,
  kind text not null default 'deposit' check (kind in ('deposit','balance','change_order')),
  status text not null default 'draft'
    check (status in ('draft','open','paid','void','uncollectible')),
  currency text not null default 'INR',
  amount_cents integer not null default 0 check (amount_cents >= 0),
  description text not null default '',
  provider text not null default 'stripe',
  provider_session_id text,
  provider_invoice_id text,
  hosted_url text,
  due_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists quotes_project_idx on public.quotes (project_id, version desc);
create index if not exists invoices_project_idx on public.invoices (project_id, created_at desc);
create unique index if not exists invoices_provider_session_idx
  on public.invoices (provider_session_id)
  where provider_session_id is not null;

alter table public.quotes enable row level security;
alter table public.invoices enable row level security;

-- Clients read the commercial documents for their own projects only.
drop policy if exists "quotes_select_own" on public.quotes;
create policy "quotes_select_own" on public.quotes
  for select using (
    exists (
      select 1 from public.projects p
      where p.id = quotes.project_id and p.owner_id = auth.uid()
    )
  );

drop policy if exists "invoices_select_own" on public.invoices;
create policy "invoices_select_own" on public.invoices
  for select using (
    exists (
      select 1 from public.projects p
      where p.id = invoices.project_id and p.owner_id = auth.uid()
    )
  );

drop policy if exists "quotes_select_staff" on public.quotes;
create policy "quotes_select_staff" on public.quotes
  for select using (public.is_staff());

drop policy if exists "invoices_select_staff" on public.invoices;
create policy "invoices_select_staff" on public.invoices
  for select using (public.is_staff());

-- All writes happen through the service role (quote engine and payment webhooks).
revoke insert, update, delete on public.quotes, public.invoices from anon, authenticated;
revoke all on public.quotes, public.invoices from anon;
grant select on public.quotes, public.invoices to authenticated;

drop trigger if exists quotes_touch_updated_at on public.quotes;
create trigger quotes_touch_updated_at
  before update on public.quotes
  for each row execute function public.touch_updated_at();

drop trigger if exists invoices_touch_updated_at on public.invoices;
create trigger invoices_touch_updated_at
  before update on public.invoices
  for each row execute function public.touch_updated_at();
