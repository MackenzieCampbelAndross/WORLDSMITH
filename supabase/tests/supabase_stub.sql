-- Minimal stand-in for the parts of a Supabase project the build-job
-- migration touches, so it can be tested on plain Postgres 15/16:
--   scripts/test-migrations.sh
-- Never run this against a real Supabase project.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

create extension if not exists pgcrypto;
create schema if not exists auth;
create schema if not exists storage;

create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.role() returns text language sql stable as
$$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;
create or replace function auth.jwt() returns jsonb language sql stable as
$$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;

create table if not exists storage.buckets (id text primary key, name text, public boolean);

create table if not exists public.companies (id uuid primary key default gen_random_uuid(), owner_id uuid);
create table if not exists public.profiles (
  id uuid primary key, email text, role text not null default 'client', company_id uuid
);
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id),
  company_id uuid references public.companies (id),
  name text not null default 'Test',
  status text not null default 'DRAFT',
  updated_at timestamptz not null default now()
);
create table if not exists public.project_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  name text not null default 'plan.pdf',
  storage_path text not null unique,
  size_bytes bigint not null default 0,
  kind text not null default 'plan'
);

create or replace function public.is_staff() returns boolean language sql stable security definer
set search_path = public as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('staff','founder','admin'));
$$;

grant usage on schema public, auth to anon, authenticated, service_role;
