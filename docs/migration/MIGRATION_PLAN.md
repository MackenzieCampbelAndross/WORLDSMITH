# Migration plan, with rollback

Branch `migration/electron-admin` in both repositories (WorldSmith and the
nested propertyai). Both were tagged `pre-migration-backup` before any change.
Every step is local commits only; nothing has been pushed, merged or applied
to the hosted Supabase project (D-004).

## Order of switching over

Each step can be stopped at, and each one says how to undo it.

| Step | What changes | How to undo |
| --- | --- | --- |
| 1. Check out the branch | Code only; `BUILD_QUEUE` defaults to `legacy`, so behaviour is today's (worker.py builds; viewer reads `worlds.glb_path`). | `git checkout master` (WorldSmith) and `git checkout updated` (propertyai). |
| 2. Back up, then apply the migration | Adds `build_job_error_codes`, `build_jobs`, `scene_versions`, the RPCs, RLS and the private `scenes` bucket. Additive: no existing table or column is changed. | Run `supabase/migrations/20261202_01_build_jobs_scene_versions.rollback.sql`. It drops the new functions and policies. The new tables and the `scenes` bucket are deliberately kept (they may hold published client scenes) and become inert; drop them by hand only after exporting their rows. |
| 3. Install the desktop app on the build machine | Electron app, engine venv, Blender 4.2.0 (UE 5.4.4 optional). | Uninstall the app. Nothing on the server depends on it. |
| 4. Set `BUILD_QUEUE=jobs` on the website | Approvals enqueue `build_jobs`. `/api/worker/jobs` returns an empty queue, so worker.py can never build at the same time as the desktop app. | Set `BUILD_QUEUE=legacy` and redeploy. Queued jobs stay in the table, unused. |
| 5. First real build and publish | Desktop app claims, builds, uploads a candidate; staff publish from the app or the ops page. Publishing a scene version clears `worlds.glb_path` for that project. The client pages and share links then load the scene version. | Set `SCENE_VERSION_DELIVERY=off` on the website: every page goes back to `worlds.glb_path`, no data touched. For a project whose world was published as a scene version, re-publish its legacy output from the ops page with `BUILD_QUEUE=legacy` (it sets `worlds.glb_path` again). Scene versions are never deleted. |
| 6. Premium (UE5), optional | Premium jobs (`renderer = 'ue5'`) from the desktop app or by hand. | Do not publish UE5 versions. The client falls back to the threejs version. |
| 7. Retire legacy paths | Not done. worker.py, the intake Build/Deliver (disabled, 410) and `/api/production/deliver` (disabled, 410) stay in the code until a month of jobs runs cleanly. | Flags: `INTAKE_BUILD_ENABLED=1`, `LEGACY_ENGINE_DELIVERY=enabled`. |

## Phases and their rollback notes

| Phase | Commits | Contents | Rollback |
| --- | --- | --- | --- |
| 0 Audit | WS `881e73a` | AUDIT.md | None needed. |
| 1 Stabilise backend | WS `0a20d31`, PAI `1a31da8`, `d7e4937` | One build trigger; compare-and-set claim on the legacy route; retries at most 3; error codes; immutable scene table and RPCs; retried, non-upserting uploads; legacy dirs moved to `propertyai/legacy/`. | Revert the commits. Flags restore the disabled routes. The legacy dirs move back with `git mv`. |
| 2 Engine split | PAI `a472d7b` | `engine/` with six typed stages, wrapping the old code unchanged. | Revert together with Phase 3 (D-013). worker.py and main.py never used it. |
| 3 Contracts | PAI `ac161bf` | `contracts/v1` JSON Schemas: plan, scene_spec, catalogue_item. | As above. |
| 4 Electron app | PAI `3d705e4`, WS `fc19a57` | `propertyai/desktop`, sidecar, version-policy route. | Remove the app; the route is read-only. |
| 5 Blender | PAI `7517afa`, `07a7d0b` | Template, materials, architecture, bake, GLB, quality gate, optimiser, harness. | Desktop builds stop; nothing else uses them. |
| 6 UE5 | PAI `5ff4312` | `ue5/`, premium queue in the app. | Unused unless a premium job is queued. |
| 7 Web client | WS `83cef1b` | Scene route, share route, viewer support for Creston GLBs and UE5 links. | Revert. Legacy worlds never depended on it; scene-version-only projects would need re-publishing a legacy GLB. |

## Schema and RPCs (migration `20261202_01`)

| Object | Purpose |
| --- | --- |
| `build_job_error_codes` | The 14 codes and whether each is retryable. Mirrored in `jobErrors.ts`, `engine/errors.py` and the desktop app; a test keeps them identical. |
| `build_jobs` | id, project_id, org_id, drawing_version, renderer, status, progress, attempts, max_attempts, locked_at, locked_by, lease_expires_at, idempotency_key, error_code, error_detail, approved_settings, scene_version_id, log. One live job per project and renderer. |
| `scene_versions` | Immutable: glb_path or ue5_artifact_path, thumbnail, validation report, scene_spec version, quality, quality_override, renderer, status (candidate → ready → superseded, or rejected). One ready version per project and renderer. |
| `enqueue_build_job(project, renderer, approval, settings)` | Idempotent per approval; drawing_version from the plan files' fingerprint (D-011). |
| `claim_next_build_job(worker, lease_seconds, renderer)` | Atomic (`SKIP LOCKED`), leased, counts attempts. |
| `advance_build_job(job, worker, status, progress, message, lease)` | Forward-only stage moves; renews the lease. |
| `fail_build_job(job, worker, code, detail)` | Structured failure; retryable codes re-queue until max_attempts. |
| `complete_build_job(...)` | Records a candidate scene version; idempotent; refuses a failing validation report. |
| `publish_scene_version(id, override_reason, published_by)` | Candidate → ready, supersedes the previous ready version of that renderer; enforces the override rule. |
| Storage `scenes` (private) | `{org_id}/{project_id}/{scene_version}/…`; written only through signed upload URLs without upsert; read only through server-signed URLs. |

RLS: staff see everything. A client sees `ready` scene versions of projects
they own. Organisation scoping is `org_id = coalesce(company_id, owner_id)`
(D-010), matching how projects are scoped today.

## Contracts

`propertyai/contracts/v1`: `plan.schema.json`, `scene_spec.schema.json`,
`catalogue_item.schema.json`, plus `contracts/MIGRATION_NOTES.md` (old
format to new). The `job` and `scene_version` contracts are the database
tables above.
