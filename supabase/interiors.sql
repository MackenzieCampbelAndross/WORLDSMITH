-- Creston Labs interiors: per-room architectural finishes and client furniture placements.
-- Run after supabase/ops-worker-lifecycle.sql. Idempotent.
--
-- Both tables are owned by the client through their project, so row level
-- security is expressed as "the project belongs to you". Staff read everything;
-- all writes go through the service role so they can be validated against the
-- reconstructed room geometry first.

create table if not exists public.room_configs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  client_id uuid not null references public.profiles (id) on delete cascade,
  floor integer not null default 0 check (floor >= 0 and floor <= 20),
  room_id integer not null check (room_id >= 0),
  room_name text not null default '',
  wall_finish_id text,
  floor_finish_id text,
  ceiling_finish_id text,
  kitchen_finish_id text,
  bathroom_finish_id text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, floor, room_id)
);

create table if not exists public.furniture_placements (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  client_id uuid not null references public.profiles (id) on delete cascade,
  floor integer not null default 0 check (floor >= 0 and floor <= 20),
  room_id integer not null check (room_id >= 0),
  asset_id text not null,
  sku text,
  label text not null default '',
  variant_id text,
  finish_id text,
  quantity integer not null default 1 check (quantity >= 1 and quantity <= 99),
  position_x numeric(9, 3) not null default 0,
  position_y numeric(9, 3) not null default 0,
  position_z numeric(9, 3) not null default 0,
  rotation_deg numeric(9, 2) not null default 0,
  size_m jsonb not null default '[0,0,0]'::jsonb,
  price_cents integer,
  price_status text not null default 'unconfigured'
    check (price_status in ('unconfigured', 'quoted', 'invoiced')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists room_configs_project_idx
  on public.room_configs (project_id, floor, room_id);
create index if not exists furniture_placements_project_idx
  on public.furniture_placements (project_id, floor, room_id);

alter table public.room_configs enable row level security;
alter table public.furniture_placements enable row level security;

drop policy if exists "room_configs_select_own" on public.room_configs;
create policy "room_configs_select_own" on public.room_configs
  for select using (
    exists (
      select 1 from public.projects p
      where p.id = room_configs.project_id and p.owner_id = auth.uid()
    )
  );

drop policy if exists "furniture_placements_select_own" on public.furniture_placements;
create policy "furniture_placements_select_own" on public.furniture_placements
  for select using (
    exists (
      select 1 from public.projects p
      where p.id = furniture_placements.project_id and p.owner_id = auth.uid()
    )
  );

drop policy if exists "room_configs_select_staff" on public.room_configs;
create policy "room_configs_select_staff" on public.room_configs
  for select using (public.is_staff());

drop policy if exists "furniture_placements_select_staff" on public.furniture_placements;
create policy "furniture_placements_select_staff" on public.furniture_placements
  for select using (public.is_staff());

-- Writes are validated against the reconstructed geometry server side.
revoke insert, update, delete on public.room_configs, public.furniture_placements
  from anon, authenticated;
revoke all on public.room_configs, public.furniture_placements from anon;
grant select on public.room_configs, public.furniture_placements to authenticated;

drop trigger if exists room_configs_touch_updated_at on public.room_configs;
create trigger room_configs_touch_updated_at
  before update on public.room_configs
  for each row execute function public.touch_updated_at();

drop trigger if exists furniture_placements_touch_updated_at on public.furniture_placements;
create trigger furniture_placements_touch_updated_at
  before update on public.furniture_placements
  for each row execute function public.touch_updated_at();
