-- Storage isolation for client project files.
-- Run after supabase/storage-fix.sql. Idempotent.
--
-- storage-fix.sql let a client read everything under their own project folder,
-- which includes the engine's working directory `worker/<runId>/` (raw GLB,
-- collision, room graph, debug rasters and logs). Clients only ever need the
-- documents they uploaded and the assets the studio publishes, so the working
-- directory is excluded here; the portal signs the published GLB server-side
-- with the service role instead.

drop policy if exists "project_files_storage_select" on storage.objects;
create policy "project_files_storage_select" on storage.objects
  for select to authenticated using (
    bucket_id = 'project-files'
    and public.owns_project_folder((storage.foldername(name))[1])
    and coalesce((storage.foldername(name))[2], '') <> 'worker'
  );

-- Clients may upload into their own project folder, but never into the engine's
-- working directory: that path is written only by the signed worker API.
drop policy if exists "project_files_storage_insert" on storage.objects;
create policy "project_files_storage_insert" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'project-files'
    and public.owns_project_folder((storage.foldername(name))[1])
    and coalesce((storage.foldername(name))[2], '') <> 'worker'
  );

-- Verification: list the storage policies on the private bucket.
select pol.polname,
  case pol.polcmd when 'r' then 'select' when 'a' then 'insert'
                  when 'w' then 'update' when 'd' then 'delete' else 'all' end as command
from pg_policy pol
join pg_class c on c.oid = pol.polrelid
where c.relname = 'objects'
  and pol.polname like 'project_files%'
order by 1;
