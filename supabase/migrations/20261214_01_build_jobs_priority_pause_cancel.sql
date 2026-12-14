-- Add priority ordering and paused status support for admin build queue control.

alter table public.build_jobs
  add column if not exists priority integer not null default 0,
  add column if not exists paused_at timestamptz;

alter table public.build_jobs
  drop constraint if exists build_jobs_status_check;

alter table public.build_jobs
  add constraint build_jobs_status_check check (status in (
    'queued', 'paused', 'claimed', 'parsing', 'reconstructing', 'furnishing',
    'optimizing', 'validating', 'uploading', 'ready', 'failed', 'cancelled'
  ));

create index if not exists build_jobs_queue_priority_idx
  on public.build_jobs (priority desc, created_at asc)
  where status = 'queued';
