-- Creston Labs Unified Platform Migration: RBAC, Lifecycle States, Ops & Local Worker
-- Run once in Supabase Dashboard -> SQL Editor (idempotent).

-- 1. Role-based access control on profiles
alter table public.profiles
  add column if not exists role text not null default 'client';

alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('client', 'staff', 'founder', 'admin'));

-- Prevent self-escalation of profiles.role via client JWT
drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update using (auth.uid() = id)
  with check (
    auth.uid() = id
    and email = coalesce(auth.jwt() ->> 'email', email)
    and role = (select p.role from public.profiles p where p.id = auth.uid())
    and (
      company_id is null
      or exists (select 1 from public.companies c where c.id = company_id and c.owner_id = auth.uid())
    )
  );

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select (
    coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') in ('staff', 'founder', 'admin')
    or exists (
      select 1 from public.profiles p
      where p.id = auth.uid()
        and p.role in ('staff', 'founder', 'admin')
    )
  );
$$;

-- 2. Never auto-create phantom processing jobs on incoming client submission
drop trigger if exists projects_submitted on public.projects;
drop function if exists public.handle_project_submitted();

-- 3. Lock down client RLS so clients cannot forge COMPLETED status or worlds rows
alter table public.projects drop constraint if exists projects_status_check;
alter table public.projects add constraint projects_status_check check (
  status in (
    'DRAFT',
    'SUBMITTED',
    'REVIEWING',
    'ASSETS_RECEIVED',
    'PROCESSING',
    'INTERNAL_REVIEW',
    'CLIENT_REVIEW',
    'COMPLETED',
    'REJECTED',
    'REVISION_REQUESTED'
  )
);

drop policy if exists "projects_update_own" on public.projects;
create policy "projects_update_own" on public.projects
  for update using (owner_id = auth.uid() and status in ('DRAFT', 'REVISION_REQUESTED'))
  with check (
    owner_id = auth.uid()
    and status in ('DRAFT', 'SUBMITTED')
    and (
      company_id is null
      or exists (select 1 from public.companies c where c.id = company_id and c.owner_id = auth.uid())
    )
  );

-- Remove client direct write access to worlds (all deliveries & publications are server-side)
drop policy if exists "worlds_insert_own" on public.worlds;
drop policy if exists "worlds_update_own" on public.worlds;

-- Ensure clients only read worlds when published or owned (strict status check on public/client reads)
drop policy if exists "worlds_select_own" on public.worlds;
create policy "worlds_select_own" on public.worlds
  for select using (
    public.is_staff()
    or (
      status = 'ready'
      and exists (
        select 1 from public.projects p
        where p.id = project_id and p.owner_id = auth.uid() and p.status = 'COMPLETED'
      )
    )
  );

-- 4. Staff visibility policies across core tables
drop policy if exists "profiles_select_staff" on public.profiles;
create policy "profiles_select_staff" on public.profiles
  for select using (public.is_staff());

drop policy if exists "companies_select_staff" on public.companies;
create policy "companies_select_staff" on public.companies
  for select using (public.is_staff());

drop policy if exists "projects_select_staff" on public.projects;
create policy "projects_select_staff" on public.projects
  for select using (public.is_staff());

drop policy if exists "projects_update_staff" on public.projects;
create policy "projects_update_staff" on public.projects
  for update using (public.is_staff())
  with check (public.is_staff());

drop policy if exists "project_files_select_staff" on public.project_files;
create policy "project_files_select_staff" on public.project_files
  for select using (public.is_staff());

drop policy if exists "processing_jobs_select_staff" on public.processing_jobs;
create policy "processing_jobs_select_staff" on public.processing_jobs
  for select using (public.is_staff());

drop policy if exists "processing_stages_select_staff" on public.processing_stages;
create policy "processing_stages_select_staff" on public.processing_stages
  for select using (public.is_staff());

drop policy if exists "activity_select_staff" on public.activity;
create policy "activity_select_staff" on public.activity
  for select using (public.is_staff());

-- 5. Worker tracking metadata on processing_jobs
alter table public.processing_jobs add column if not exists worker_id text;
alter table public.processing_jobs add column if not exists run_id text;
alter table public.processing_jobs add column if not exists attempt_count integer not null default 0;
alter table public.processing_jobs add column if not exists lease_expires_at timestamptz;
alter table public.processing_jobs add column if not exists validation_report jsonb;
alter table public.processing_jobs add column if not exists asset_manifest jsonb;
alter table public.processing_jobs add column if not exists logs text[] not null default '{}'::text[];
