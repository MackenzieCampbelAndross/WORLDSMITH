-- Rollback for 20261202_01_build_jobs_scene_versions.sql.
--
-- Removes the functions, trigger and policies the migration added. The two
-- tables and the `scenes` bucket are deliberately NOT dropped: they may hold
-- published client scenes, and the migration rules forbid dropping tables or
-- deleting stored client files. They become inert (no RPCs write to them).
-- Drop them by hand only after exporting their rows and confirming no viewer
-- reads them.

drop function if exists public.publish_scene_version(uuid, text, uuid);
drop function if exists public.complete_build_job(uuid, text, uuid, text, text, text, jsonb, text, text, jsonb, text, text);
drop function if exists public.fail_build_job(uuid, text, text, jsonb);
drop function if exists public.advance_build_job(uuid, text, text, integer, text, integer);
drop function if exists public.claim_next_build_job(text, integer, text);
drop function if exists public.enqueue_build_job(uuid, text, text, jsonb);
drop function if exists public.require_staff_or_service();
drop function if exists public.build_job_stage_rank(text);

-- Keep the immutability trigger: removing it would make published rows
-- editable. Uncomment only if the tables are being retired entirely.
-- drop trigger if exists scene_versions_immutable on public.scene_versions;
-- drop function if exists public.scene_versions_guard();

drop policy if exists "scene_versions_select" on public.scene_versions;
drop policy if exists "build_jobs_select_staff" on public.build_jobs;
drop policy if exists "build_job_error_codes_read" on public.build_job_error_codes;
