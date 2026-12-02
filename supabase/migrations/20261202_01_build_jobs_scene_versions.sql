-- Phase 1 + 3: build job queue, immutable scene versions, atomic claiming.
--
-- NOT APPLIED to any hosted project by the migration run. Apply it to a local
-- (`supabase start`) or development project first; see MIGRATION_REPORT.md.
-- Additive and idempotent: it creates new tables, functions, policies and one
-- private bucket. It never alters or drops an existing table or row.
-- Rollback: supabase/migrations/20261202_01_build_jobs_scene_versions.rollback.sql
--
-- Organisation scoping: there is no organisations table. org_id is the
-- project's company_id, or the owner's id for clients without a company,
-- matching how storage folders and RLS already scope data (DECISIONS.md D-010).

-- ---------------------------------------------------------------------------
-- 1. Error codes (mirrors src/lib/jobErrors.ts and engine/errors.py)
-- ---------------------------------------------------------------------------
create table if not exists public.build_job_error_codes (
  code text primary key,
  retryable boolean not null,
  label text not null
);

insert into public.build_job_error_codes (code, retryable, label) values
  ('SCALE_UNCONFIRMED', false, 'Building dimensions need confirming'),
  ('SOURCE_MISSING', false, 'No drawing could be downloaded'),
  ('SOURCE_DOWNLOAD_FAILED', true, 'Drawing download failed'),
  ('PARSE_FAILED', false, 'The drawing could not be read'),
  ('GEOMETRY_INVALID', false, 'Generated geometry failed validation'),
  ('CONTRACT_INVALID', false, 'A plan or scene file broke its schema'),
  ('VALIDATION_MISMATCH', false, 'The model does not match the drawing'),
  ('QUALITY_GATE_FAILED', false, 'The visual quality gate failed'),
  ('RENDERER_VERSION_MISMATCH', false, 'Blender or UE5 version is not the pinned one'),
  ('RENDERER_FAILED', true, 'Blender or UE5 exited with an error'),
  ('UPLOAD_FAILED', true, 'Uploading outputs failed'),
  ('LEASE_LOST', true, 'Another worker took over this job'),
  ('ATTEMPTS_EXHAUSTED', false, 'Retry limit reached'),
  ('INTERNAL', false, 'Unexpected worker error')
on conflict (code) do update set retryable = excluded.retryable, label = excluded.label;

alter table public.build_job_error_codes enable row level security;
drop policy if exists "build_job_error_codes_read" on public.build_job_error_codes;
create policy "build_job_error_codes_read" on public.build_job_error_codes
  for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- 2. Jobs
-- ---------------------------------------------------------------------------
create table if not exists public.build_jobs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  org_id uuid not null,
  drawing_version integer not null check (drawing_version >= 1),
  drawing_fingerprint text not null,
  renderer text not null default 'threejs' check (renderer in ('threejs', 'ue5')),
  status text not null default 'queued' check (status in (
    'queued', 'claimed', 'parsing', 'reconstructing', 'furnishing',
    'optimizing', 'validating', 'uploading', 'ready', 'failed', 'cancelled'
  )),
  progress integer not null default 0 check (progress between 0 and 100),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 10),
  locked_at timestamptz,
  locked_by text,
  lease_expires_at timestamptz,
  idempotency_key text not null unique,
  error_code text references public.build_job_error_codes (code),
  error_detail jsonb,
  approved_settings jsonb not null default '{}'::jsonb,
  scene_version_id uuid,
  log jsonb not null default '[]'::jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists build_jobs_claimable_idx
  on public.build_jobs (status, created_at)
  where status not in ('ready', 'failed', 'cancelled');
create index if not exists build_jobs_project_idx on public.build_jobs (project_id, created_at desc);

-- Only one live (non-terminal) job per project and renderer: a second approval
-- while one is building is refused rather than queued twice.
create unique index if not exists build_jobs_one_live_per_project
  on public.build_jobs (project_id, renderer)
  where status not in ('ready', 'failed', 'cancelled');

alter table public.build_jobs enable row level security;
drop policy if exists "build_jobs_select_staff" on public.build_jobs;
create policy "build_jobs_select_staff" on public.build_jobs
  for select to authenticated using (public.is_staff());
-- No insert/update/delete policies: every write goes through the functions
-- below, which check staff role, lock rows and validate transitions.

-- ---------------------------------------------------------------------------
-- 3. Scene versions (immutable published outputs)
-- ---------------------------------------------------------------------------
create table if not exists public.scene_versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  org_id uuid not null,
  job_id uuid references public.build_jobs (id) on delete set null,
  version integer not null check (version >= 1),
  renderer text not null check (renderer in ('threejs', 'ue5')),
  status text not null default 'candidate'
    check (status in ('candidate', 'ready', 'rejected', 'superseded')),
  -- threejs: scene.glb; ue5: a packaged build archive or a Pixel Streaming
  -- descriptor (see docs/ue5/README.md). Exactly one entry point is set.
  glb_path text,
  ue5_artifact_path text,
  ue5_delivery text check (ue5_delivery in ('packaged', 'pixel_streaming', 'video')),
  thumbnail_path text,
  validation_path text,
  validation_report jsonb not null default '{}'::jsonb,
  scene_spec_path text,
  scene_spec_version text,
  quality jsonb not null default '{}'::jsonb,
  quality_override jsonb,
  storage_bucket text not null default 'scenes',
  created_by text,
  created_at timestamptz not null default now(),
  published_by uuid,
  published_at timestamptz,
  unique (project_id, version),
  check (
    (renderer = 'threejs' and glb_path is not null)
    or (renderer = 'ue5' and ue5_artifact_path is not null)
  )
);

create index if not exists scene_versions_project_idx on public.scene_versions (project_id, version desc);
create unique index if not exists scene_versions_one_ready_per_renderer
  on public.scene_versions (project_id, renderer) where status = 'ready';

alter table public.scene_versions enable row level security;
drop policy if exists "scene_versions_select" on public.scene_versions;
create policy "scene_versions_select" on public.scene_versions
  for select to authenticated using (
    public.is_staff()
    or (
      status = 'ready'
      and exists (
        select 1 from public.projects p
        where p.id = project_id and p.owner_id = auth.uid()
      )
    )
  );

-- Immutability: content columns never change after insert; status may only
-- move candidate -> ready | rejected, ready -> superseded; the override and
-- publisher are written once, on the move to ready. Rows are never deleted.
create or replace function public.scene_versions_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'scene_versions are immutable and cannot be deleted (%).', old.id
      using errcode = 'P0001';
  end if;

  if new.project_id is distinct from old.project_id
     or new.org_id is distinct from old.org_id
     or new.job_id is distinct from old.job_id
     or new.version is distinct from old.version
     or new.renderer is distinct from old.renderer
     or new.glb_path is distinct from old.glb_path
     or new.ue5_artifact_path is distinct from old.ue5_artifact_path
     or new.ue5_delivery is distinct from old.ue5_delivery
     or new.thumbnail_path is distinct from old.thumbnail_path
     or new.validation_path is distinct from old.validation_path
     or new.validation_report is distinct from old.validation_report
     or new.scene_spec_path is distinct from old.scene_spec_path
     or new.scene_spec_version is distinct from old.scene_spec_version
     or new.quality is distinct from old.quality
     or new.storage_bucket is distinct from old.storage_bucket
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'scene_version % is immutable; publish a new version instead.', old.id
      using errcode = 'P0001';
  end if;

  if new.status is distinct from old.status then
    if not (
      (old.status = 'candidate' and new.status in ('ready', 'rejected'))
      or (old.status = 'ready' and new.status = 'superseded')
    ) then
      raise exception 'scene_version % cannot move from % to %.', old.id, old.status, new.status
        using errcode = 'P0001';
    end if;
  end if;

  if (new.quality_override is distinct from old.quality_override
      or new.published_by is distinct from old.published_by
      or new.published_at is distinct from old.published_at)
     and not (old.status = 'candidate' and new.status = 'ready') then
    raise exception 'scene_version % publication fields are written once, on publish.', old.id
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

drop trigger if exists scene_versions_immutable on public.scene_versions;
create trigger scene_versions_immutable
  before update or delete on public.scene_versions
  for each row execute function public.scene_versions_guard();

-- ---------------------------------------------------------------------------
-- 4. Helpers
-- ---------------------------------------------------------------------------
create or replace function public.build_job_stage_rank(p_status text)
returns integer
language sql
immutable
as $$
  select case p_status
    when 'queued' then 0
    when 'claimed' then 1
    when 'parsing' then 2
    when 'reconstructing' then 3
    when 'furnishing' then 4
    when 'optimizing' then 5
    when 'validating' then 6
    when 'uploading' then 7
    when 'ready' then 8
    else null
  end;
$$;

create or replace function public.require_staff_or_service()
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') = 'service_role' then
    return;
  end if;
  if not public.is_staff() then
    raise exception 'Only Creston staff can manage build jobs.' using errcode = '42501';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. RPCs
-- ---------------------------------------------------------------------------

-- Queue a build for a founder-approved project. Idempotent: the same project,
-- drawings, renderer and approval stamp return the existing job.
create or replace function public.enqueue_build_job(
  p_project_id uuid,
  p_renderer text default 'threejs',
  p_approval_stamp text default null,
  p_settings jsonb default '{}'::jsonb
)
returns public.build_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_project public.projects;
  v_fingerprint text;
  v_version integer;
  v_key text;
  v_job public.build_jobs;
begin
  perform public.require_staff_or_service();

  select * into v_project from public.projects where id = p_project_id;
  if not found then
    raise exception 'Project % not found.', p_project_id using errcode = 'P0002';
  end if;

  select coalesce(md5(string_agg(storage_path || ':' || size_bytes::text, '|' order by storage_path)), 'none')
    into v_fingerprint
    from public.project_files
   where project_id = p_project_id and kind = 'plan';

  select coalesce(max(drawing_version), 0) into v_version
    from public.build_jobs where project_id = p_project_id;
  if v_version = 0 or not exists (
    select 1 from public.build_jobs
     where project_id = p_project_id and drawing_fingerprint = v_fingerprint
  ) then
    v_version := v_version + 1;
  else
    select drawing_version into v_version from public.build_jobs
     where project_id = p_project_id and drawing_fingerprint = v_fingerprint
     order by created_at desc limit 1;
  end if;

  v_key := p_project_id::text || ':' || v_fingerprint || ':' || coalesce(p_renderer, 'threejs')
           || ':' || coalesce(p_approval_stamp, 'unstamped');

  select * into v_job from public.build_jobs where idempotency_key = v_key;
  if found then
    return v_job;
  end if;

  insert into public.build_jobs (
    project_id, org_id, drawing_version, drawing_fingerprint, renderer,
    idempotency_key, approved_settings, created_by
  ) values (
    p_project_id,
    coalesce(v_project.company_id, v_project.owner_id),
    v_version,
    v_fingerprint,
    coalesce(p_renderer, 'threejs'),
    v_key,
    coalesce(p_settings, '{}'::jsonb),
    auth.uid()
  )
  returning * into v_job;
  return v_job;
end;
$$;

-- Atomically claim the oldest claimable job. FOR UPDATE SKIP LOCKED means two
-- callers never receive the same row: the second skips the locked row and
-- takes the next one (or nothing).
create or replace function public.claim_next_build_job(
  p_worker text,
  p_lease_seconds integer default 900,
  p_renderer text default null
)
returns setof public.build_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform public.require_staff_or_service();
  if coalesce(trim(p_worker), '') = '' then
    raise exception 'p_worker is required.' using errcode = '22023';
  end if;

  -- Jobs whose lease expired after the last allowed attempt fail for good.
  update public.build_jobs
     set status = 'failed',
         error_code = 'ATTEMPTS_EXHAUSTED',
         error_detail = jsonb_build_object('message', 'Lease expired on the final attempt.', 'locked_by', locked_by),
         locked_by = null, locked_at = null, lease_expires_at = null,
         updated_at = now()
   where status in ('claimed', 'parsing', 'reconstructing', 'furnishing', 'optimizing', 'validating', 'uploading')
     and lease_expires_at < now()
     and attempts >= max_attempts;

  select id into v_id
    from public.build_jobs
   where attempts < max_attempts
     and (p_renderer is null or renderer = p_renderer)
     and (
       status = 'queued'
       or (status in ('claimed', 'parsing', 'reconstructing', 'furnishing', 'optimizing', 'validating', 'uploading')
           and lease_expires_at < now())
     )
   order by created_at
   for update skip locked
   limit 1;

  if v_id is null then
    return;
  end if;

  return query
  update public.build_jobs
     set status = 'claimed',
         progress = 5,
         attempts = attempts + 1,
         locked_by = p_worker,
         locked_at = now(),
         lease_expires_at = now() + make_interval(secs => greatest(60, least(p_lease_seconds, 3600))),
         error_code = null,
         error_detail = null,
         log = log || jsonb_build_array(jsonb_build_object('at', now(), 'event', 'claimed', 'by', p_worker)),
         updated_at = now()
   where id = v_id
  returning *;
end;
$$;

-- Move a claimed job forward one or more stages and extend its lease. Refuses
-- backwards moves, moves by a worker that does not hold the lease, and moves
-- after the lease expired (the job may already belong to someone else).
create or replace function public.advance_build_job(
  p_job_id uuid,
  p_worker text,
  p_status text,
  p_progress integer default null,
  p_message text default null,
  p_lease_seconds integer default 900
)
returns public.build_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.build_jobs;
  v_from integer;
  v_to integer;
begin
  perform public.require_staff_or_service();
  select * into v_job from public.build_jobs where id = p_job_id for update;
  if not found then
    raise exception 'Job % not found.', p_job_id using errcode = 'P0002';
  end if;
  if v_job.locked_by is distinct from p_worker or v_job.lease_expires_at < now() then
    raise exception 'LEASE_LOST: job % is not leased to %.', p_job_id, p_worker using errcode = 'P0001';
  end if;
  v_from := public.build_job_stage_rank(v_job.status);
  v_to := public.build_job_stage_rank(p_status);
  if v_from is null or v_to is null or v_to < v_from or p_status in ('queued', 'ready') then
    raise exception 'Job % cannot move from % to %.', p_job_id, v_job.status, p_status using errcode = 'P0001';
  end if;

  update public.build_jobs
     set status = p_status,
         progress = coalesce(greatest(0, least(99, p_progress)), progress),
         lease_expires_at = now() + make_interval(secs => greatest(60, least(p_lease_seconds, 3600))),
         log = case when p_message is null then log
                    else log || jsonb_build_array(jsonb_build_object('at', now(), 'status', p_status, 'message', left(p_message, 500)))
               end,
         updated_at = now()
   where id = p_job_id
  returning * into v_job;
  return v_job;
end;
$$;

-- Record a failure with a structured code. Retryable codes go back to the
-- queue while attempts remain; everything else is terminal until a human
-- re-approves (which enqueues a new job with a new idempotency key).
create or replace function public.fail_build_job(
  p_job_id uuid,
  p_worker text,
  p_error_code text,
  p_error_detail jsonb default '{}'::jsonb
)
returns public.build_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.build_jobs;
  v_code text;
  v_retry boolean;
begin
  perform public.require_staff_or_service();
  select * into v_job from public.build_jobs where id = p_job_id for update;
  if not found then
    raise exception 'Job % not found.', p_job_id using errcode = 'P0002';
  end if;
  if v_job.locked_by is distinct from p_worker then
    raise exception 'LEASE_LOST: job % is not leased to %.', p_job_id, p_worker using errcode = 'P0001';
  end if;
  if v_job.status in ('ready', 'failed', 'cancelled') then
    return v_job;
  end if;

  select code, retryable into v_code, v_retry
    from public.build_job_error_codes where code = p_error_code;
  if v_code is null then
    v_code := 'INTERNAL';
    v_retry := false;
  end if;

  update public.build_jobs
     set status = case when v_retry and attempts < max_attempts then 'queued' else 'failed' end,
         error_code = case when v_retry and attempts >= max_attempts then 'ATTEMPTS_EXHAUSTED' else v_code end,
         error_detail = coalesce(p_error_detail, '{}'::jsonb) || jsonb_build_object('original_code', v_code),
         locked_by = null, locked_at = null, lease_expires_at = null,
         log = log || jsonb_build_array(jsonb_build_object('at', now(), 'event', 'failed', 'code', v_code)),
         updated_at = now()
   where id = p_job_id
  returning * into v_job;
  return v_job;
end;
$$;

-- Record the uploaded outputs as a new immutable candidate scene_version and
-- mark the job ready. The version number is allocated under the project's
-- row lock, so concurrent completions cannot share a number.
create or replace function public.complete_build_job(
  p_job_id uuid,
  p_worker text,
  p_scene_version_id uuid,
  p_glb_path text,
  p_thumbnail_path text,
  p_validation_path text,
  p_validation_report jsonb,
  p_scene_spec_path text default null,
  p_scene_spec_version text default null,
  p_quality jsonb default '{}'::jsonb,
  p_ue5_artifact_path text default null,
  p_ue5_delivery text default null
)
returns public.scene_versions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.build_jobs;
  v_version integer;
  v_scene public.scene_versions;
begin
  perform public.require_staff_or_service();
  select * into v_job from public.build_jobs where id = p_job_id for update;
  if not found then
    raise exception 'Job % not found.', p_job_id using errcode = 'P0002';
  end if;

  -- Idempotent: the same job completing twice returns the version it made.
  if v_job.status = 'ready' and v_job.scene_version_id is not null then
    select * into v_scene from public.scene_versions where id = v_job.scene_version_id;
    return v_scene;
  end if;
  if v_job.locked_by is distinct from p_worker or v_job.lease_expires_at < now() then
    raise exception 'LEASE_LOST: job % is not leased to %.', p_job_id, p_worker using errcode = 'P0001';
  end if;
  if coalesce((p_validation_report ->> 'passed')::boolean, (p_validation_report ->> 'geometry_valid')::boolean, false) is not true then
    raise exception 'VALIDATION_MISMATCH: validation report does not pass; nothing is recorded.' using errcode = 'P0001';
  end if;

  perform 1 from public.projects where id = v_job.project_id for update;
  select coalesce(max(version), 0) + 1 into v_version
    from public.scene_versions where project_id = v_job.project_id;

  insert into public.scene_versions (
    id, project_id, org_id, job_id, version, renderer, status,
    glb_path, ue5_artifact_path, ue5_delivery, thumbnail_path, validation_path,
    validation_report, scene_spec_path, scene_spec_version, quality, created_by
  ) values (
    coalesce(p_scene_version_id, gen_random_uuid()), v_job.project_id, v_job.org_id, v_job.id,
    v_version, v_job.renderer, 'candidate',
    p_glb_path, p_ue5_artifact_path, p_ue5_delivery, p_thumbnail_path, p_validation_path,
    coalesce(p_validation_report, '{}'::jsonb), p_scene_spec_path, p_scene_spec_version,
    coalesce(p_quality, '{}'::jsonb), p_worker
  )
  returning * into v_scene;

  update public.build_jobs
     set status = 'ready', progress = 100, scene_version_id = v_scene.id,
         locked_by = null, locked_at = null, lease_expires_at = null,
         log = log || jsonb_build_array(jsonb_build_object('at', now(), 'event', 'ready', 'scene_version', v_scene.id)),
         updated_at = now()
   where id = p_job_id;
  return v_scene;
end;
$$;

-- Publish a candidate: it becomes the project's ready version for its
-- renderer; the previous ready version of that renderer is superseded. A
-- candidate whose quality gate failed needs a written override reason.
create or replace function public.publish_scene_version(
  p_scene_version_id uuid,
  p_override_reason text default null,
  -- Only honoured for the service role (the website publishes on behalf of
  -- the signed-in founder); a staff JWT always records its own uid.
  p_published_by uuid default null
)
returns public.scene_versions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scene public.scene_versions;
  v_gate_passed boolean;
begin
  perform public.require_staff_or_service();
  select * into v_scene from public.scene_versions where id = p_scene_version_id for update;
  if not found then
    raise exception 'Scene version % not found.', p_scene_version_id using errcode = 'P0002';
  end if;
  if v_scene.status = 'ready' then
    return v_scene;
  end if;
  if v_scene.status <> 'candidate' then
    raise exception 'Scene version % is %, not a candidate.', p_scene_version_id, v_scene.status using errcode = 'P0001';
  end if;

  v_gate_passed := coalesce((v_scene.quality ->> 'passed')::boolean, true);
  if not v_gate_passed and coalesce(length(trim(p_override_reason)), 0) < 10 then
    raise exception 'QUALITY_GATE_FAILED: publishing a failed candidate needs a written override reason (10+ characters).'
      using errcode = 'P0001';
  end if;

  update public.scene_versions
     set status = 'superseded'
   where project_id = v_scene.project_id and renderer = v_scene.renderer and status = 'ready';

  update public.scene_versions
     set status = 'ready',
         published_by = coalesce(auth.uid(), case when auth.role() = 'service_role' then p_published_by end),
         published_at = now(),
         quality_override = case when v_gate_passed then null else jsonb_build_object(
           'reason', trim(p_override_reason),
           'by', coalesce(auth.uid(), case when auth.role() = 'service_role' then p_published_by end),
           'at', now(),
           'failed_checks', coalesce(v_scene.quality -> 'failed_checks', '[]'::jsonb)
         ) end
   where id = p_scene_version_id
  returning * into v_scene;
  return v_scene;
end;
$$;

revoke all on function public.enqueue_build_job(uuid, text, text, jsonb) from public, anon;
revoke all on function public.claim_next_build_job(text, integer, text) from public, anon;
revoke all on function public.advance_build_job(uuid, text, text, integer, text, integer) from public, anon;
revoke all on function public.fail_build_job(uuid, text, text, jsonb) from public, anon;
revoke all on function public.complete_build_job(uuid, text, uuid, text, text, text, jsonb, text, text, jsonb, text, text) from public, anon;
revoke all on function public.publish_scene_version(uuid, text, uuid) from public, anon;
grant execute on function public.enqueue_build_job(uuid, text, text, jsonb) to authenticated, service_role;
grant execute on function public.claim_next_build_job(text, integer, text) to authenticated, service_role;
grant execute on function public.advance_build_job(uuid, text, text, integer, text, integer) to authenticated, service_role;
grant execute on function public.fail_build_job(uuid, text, text, jsonb) to authenticated, service_role;
grant execute on function public.complete_build_job(uuid, text, uuid, text, text, text, jsonb, text, text, jsonb, text, text) to authenticated, service_role;
grant execute on function public.publish_scene_version(uuid, text, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Storage: private `scenes` bucket with the target layout
--    scenes/{org_id}/{project_id}/{scene_version}/scene.glb | thumbnail.webp | validation.json
--    Writes only through server-issued signed upload URLs; reads through
--    server-signed URLs. No client policies are added.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('scenes', 'scenes', false)
on conflict (id) do nothing;
