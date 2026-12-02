# Migration decisions

Every choice made without asking during the autonomous Electron admin
migration, with the reasoning and how to undo it. Numbered in the order they
were made. "Reversible" means a code or config change, not a data migration.

## D-001 Work on copies, deliver as branches

The laptop's working trees had uncommitted work from other sessions (engine
files in propertyai, viewer files in WorldSmith), and another thread is
actively committing viewer-realism work to `master`. Checking out a new branch
in that shared working tree would have carried those changes onto my branch
or moved other threads' commits off `master`. So I bundled each repository,
did the work on a clone, and fetched the finished branch
`migration/electron-admin` back into each repository without touching the
working tree or the checked-out branch.

Undo: `git branch -D migration/electron-admin` in each repository.

## D-002 Snapshot the uncommitted engine as the branch baseline

Committed propertyai `HEAD` cannot import `reconciled_pipeline` (see AUDIT.md
section 0). The first commit on the propertyai migration branch is a verbatim
snapshot of the laptop's uncommitted engine/admin files at 18:20 UTC. Without
it the branch would not run. It does not alter the laptop's working tree or
the `updated` branch. If that work is later committed to `updated`
differently, rebase the migration branch onto it and drop this commit.

## D-003 One build trigger: worker queue, with a switch to the job table

Two paths could build the same project (AUDIT.md section 3). Kept: path A,
the claimed worker queue. Disabled: path B, engine intake Build/Deliver
(returns 410; `INTAKE_BUILD_ENABLED=1` restores it) and the website's
`/api/production/deliver` (returns 410; `LEGACY_ENGINE_DELIVERY=enabled`
restores it). The intake auto-sync stays on because the admin dashboard reads
drawings from it; it never builds.

The new `build_jobs` table is introduced behind `BUILD_QUEUE` on the website:
`legacy` (default) keeps today's behaviour exactly; `jobs` enqueues on
approval and makes `/api/worker/jobs` and its claim route return an empty queue
/ 409, so worker.py and the desktop app can never both build. Switching back is
an env change.

## D-004 Treat the only Supabase project as production

The repositories reference exactly one Supabase project (the fallback URL in
`src/lib/supabaseConfig.ts`), and no development project or local Supabase
config exists. So no migration was applied anywhere hosted. The SQL was tested
on a throwaway local Postgres 16 with a Supabase stub
(`bash scripts/test-migrations.sh`), including a concurrent claim race.

## D-005 Atomic claim on the legacy path with compare-and-set

The legacy claim route did read-then-write. Rather than requiring the new
migration first, it now updates `projects` only `where id = ? and status = ?
and updated_at = ?` (the values it just read) and treats zero rows as "another
worker won" (409, `LEASE_LOST`). Works on the current schema with no
migration. The job table uses `FOR UPDATE SKIP LOCKED` instead.

## D-006 Retry limit of 3 per approval

`WORKER_MAX_ATTEMPTS = 3` (website) and `max_attempts = 3` (job table). A
founder approval, re-queue or client dimension confirmation resets the count.
Uploads retry 3 times with exponential backoff, but never on a 4xx other than
408/429.

## D-007 Structured error codes

Fourteen codes, defined in three places that a test keeps identical:
`WorldSmith/src/lib/jobErrors.ts`, `engine/errors.py`, and the
`build_job_error_codes` table (plus the desktop app's copy). Old workers that
send no code are recorded as `INTERNAL`.

## D-008 Immutability is enforced by the database

`scene_versions` content columns cannot change after insert, rows cannot be
deleted, and status only moves candidate -> ready | rejected and ready ->
superseded (trigger `scene_versions_guard`). Storage uploads for scene
versions are signed without upsert. The legacy `worlds` row stays mutable
because the current viewer reads it.

## D-009 Candidate, then publish

A finished build creates a `candidate` scene version and the job becomes
`ready`. Only a staff publish turns it into the project's `ready` version. That
keeps today's founder QA step. A candidate whose quality gate failed can only
be published with a written override reason (10+ characters), stored on the
row.

## D-010 org_id = company_id, else owner_id

There is no organisations table. Projects have `company_id` (nullable) and
`owner_id`. Storage and RLS already scope by owner. `org_id` is
`coalesce(company_id, owner_id)`, fixed at enqueue time.

## D-011 Drawing version from the plan files' fingerprint

There is no drawing version column. `enqueue_build_job` fingerprints the
project's `kind = 'plan'` files (path + size); a new fingerprint increments
`drawing_version`. The idempotency key is project + fingerprint + renderer +
approval stamp.

## D-012 Legacy directories moved, not deleted

`propertyai/backend` and `propertyai/reconstruction` moved to
`propertyai/legacy/` (no references found; AUDIT.md section 4). The gitignored
`backend/.env` on the laptop is not tracked, so it stays at
`propertyai/backend/.env` when the branch is checked out.

## D-013 Phase 2 and Phase 3 commits are not separately runnable

The engine split (Phase 2, propertyai `a472d7b`) imports `engine/contracts.py`
and the schema files that were committed with Phase 3 (`ac161bf`), because
the split pipeline writes plan.json and scene_spec.json. Check out `ac161bf`
or later to run the split engine. Rolling back only Phase 3 means rolling back
Phase 2 too.

## D-014 The desktop app uses the staff JWT, never a service key

The app signs in with Supabase email/password using the publishable key, then
checks `profiles.role` is staff, founder or admin (the RPCs check again with
`require_staff_or_service()`). Job state moves through the RPCs directly.
Anything that needs the service role (signing source download URLs, signing
upload URLs, copying job state onto `projects`, publishing) goes through the
website's `/api/admin/jobs/*` and `/api/ops/projects/*/publish` routes, which
hold the key server-side. Settings refuse any `sb_secret_` or `service_role`
key outright.

## D-015 Sidecar over stdio, not local HTTP

Newline-delimited JSON on the child's stdin/stdout. No port is opened, so
nothing else on the machine can drive the engine, and there is no port clash
with the engine's FastAPI server (:8002) if that is also running. Engine
prints are redirected to stderr, which the app writes to its log.

## D-016 The engine is not bundled into the installer

The engine needs OpenCV, PaddleOCR and its own venv (several GB with GPU
wheels). The app launches `python sidecar.py` from the engine folder and
python executable set in Settings. Only contracts, Blender scripts and UE5
scripts are packaged as extra resources. Bundling a frozen engine is
remaining work.

## D-017 A build whose quality gate fails still becomes a candidate

`complete_build_job` requires geometry validation to pass (else nothing is
recorded). The visual quality gate result is stored on the candidate; a failed
gate blocks publish unless a staff member writes an override reason (D-009).
This keeps the evidence for review instead of discarding the build.

## D-018 Desktop version policy from website env

`GET /api/admin/desktop-version` returns `DESKTOP_MIN_VERSION` (default
0.1.0), `DESKTOP_LATEST_VERSION` and `DESKTOP_DOWNLOAD_URL`. An older app
refuses to claim jobs. No auto-download: electron-updater would need a
release feed and code signing that do not exist yet.

## D-019 Glass is alpha-blended, not transmissive

`KHR_materials_transmission` makes three.js render the opaque scene twice
(a transmission pass), which took the worst room view from 196 to 374 draw
calls, over the 300 budget. Glass is exported as an alpha-blended material
(`alpha = max(0.08, 1 − 0.92 × transmission)`) and excluded from the bake.

## D-020 Exposure is calibrated against Cycles, written into the GLB

The viewer reads `extras.crestionRender.exposure = 2^(EV − 2.7)` and
`environmentIntensity` (median interior irradiance, scaled). The constant was
fitted on the villa spawn view so the harness matches the Cycles preview's
mean brightness (VISUAL_QUALITY_REPORT.md). Legacy GLBs without the extras
keep the viewer's existing presets.

## D-021 The reference viewer harness stands in for "test on a laptop"

The desktop app renders every build in a hidden Electron window using the same
three.js version and render rules as the client viewer
(`desktop/src/harness`). It measures draw calls, triangles, texture memory and
frame time on the build machine's own GPU. A software renderer
(SwiftShader, llvmpipe) always fails the frame-rate check, so a build made
without a GPU can only be published with a written override.

## D-022 KTX2 is not produced

`toktx` (KTX-Software) is not installed on the build machine and cannot be
installed from here. Textures stay WebP (EXT_texture_webp); geometry is
meshopt-compressed. The quality gate records `ktx2: false` and keeps texture
memory under budget instead. Adding KTX2 later is a change to
`desktop/src/main/optimizeGlb.ts` only.

## D-023 Phase 7 signs scene versions on the server

The `scenes` bucket is private and has no owner storage policies. Rather than
adding storage policies (a production change), `GET /api/portal/projects/[id]/scene`
checks ownership or staff and returns short-lived signed URLs for the latest
`ready` version. `/api/w/[slug]` does the same for share links. Both fall
back to `worlds.glb_path`, so legacy worlds keep working and turning the
feature off is a matter of not publishing scene versions.

## D-024 Creston-built GLBs keep their authored materials in the viewer

`DeliveredWorld` refines legacy engine materials by name. A GLB carrying
`extras.crestionRender` was authored in Blender with full PBR maps, so the
viewer only sets anisotropy, uses the per-material lightmap page, includes trim
in the bake, and applies the GLB's tone mapping and exposure while the bake is
on. Turning the bake off (the evening preset) returns to the viewer's own
lighting. Legacy GLBs take the old path unchanged.

## D-025 UE5 imports the Blender GLB, not the raw scene_spec

The premium scene must be geometrically identical to the published web
scene. `ue5/creston_import.py` imports the Blender-built `scene.glb` (same
walls, openings, trim, furniture and materials) and adds only Unreal
lighting, cameras and post-processing, all derived from `scene_spec.json` and
the GLB's render extras. The import is checked against the plan footprint;
the coordinate mapping is chosen from the imported bounds instead of
assumed, because importers differ between engine versions.

## D-026 Premium builds have their own queue and no visual gate

`claim_next_build_job(..., 'ue5')` only returns premium jobs, and the desktop
app checks the Unreal pin only for them, so a missing or wrong Unreal never
blocks a standard build. There is no automated visual gate for UE5 renders:
the geometry already passed the standard gate, and Unreal lighting is
reviewed by a person before publish (RUNBOOK.md R-6).

## D-027 Draft tier is for iteration, not publishing

At the draft tier (512 px tiles, CPU bake) the denoiser residual stays above
the bake-clean threshold, so the gate fails it. That is intended: publishable
builds use the standard tier (1024 px, 256 samples) on the build machine's GPU.
