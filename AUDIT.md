# Phase 0 audit: upload to GLB, as of `pre-migration-backup`

Scope: the WorldSmith repository (client website, port 3100) and the nested
`propertyai` repository (admin dashboard on port 3000, FastAPI engine on port
8002, `worker.py`). Both repositories were tagged `pre-migration-backup` before
any change:

| Repository | Branch at tag | Tag commit |
|---|---|---|
| WorldSmith | `master` | `39c762c` |
| propertyai | `updated` | `3cee370` |

Anything I could not confirm from code is marked **unverified**.

## 0. Important finding before anything else

The committed propertyai `HEAD` does not start. `reconciled_pipeline.py`
imports `UNRESOLVED_SCALE_METHODS` from `improved_floor_plan_parser.py`, which
only exists in the **uncommitted** working tree on the laptop. The laptop's
working tree also holds uncommitted changes to `main.py` (4,375 lines; the
committed file is 3,769), `geometry_builder.py`, `furnishing.py`,
`furniture_assets.py`, three `multi_model` services, four test files, the
admin `create-tour` page and `frontend/src/lib/reconstruction.ts`, plus the
untracked `frontend/src/components/ScaleCalibrationReview.tsx`.

The migration branch therefore starts with one snapshot commit of that working
tree (see DECISIONS.md D-002). The laptop's working tree and the `updated`
branch were not modified.

## 1. Upload to GLB, file by file

| Step | File | What happens |
|---|---|---|
| 1. Client creates project | `WorldSmith/src/app/(portal)/projects/new/page.tsx` -> `src/lib/portal.ts` (`createProject`) | Inserts `projects` row with `status = 'DRAFT'` using the browser Supabase client (RLS `projects_insert_own`). |
| 2. Client uploads drawing | `src/lib/storage.ts` (browser) or `src/app/api/portal/upload/route.ts` (server) | File goes to private bucket `project-files` at `{owner_id}/{project_id}/...` (path built in `storage.ts`; storage policies in `supabase/storage-fix.sql`, `storage-isolation.sql`). A `project_files` row records it. |
| 3. Client submits | `src/lib/production.ts` `submitProductionRequest` -> `src/app/api/production/request/route.ts` | Service role sets `projects.status = 'SUBMITTED'`, `visualization_scope.ops.workflowState = 'PENDING_REVIEW'`; upserts `processing_jobs` (`queued`). Never triggers a build. |
| 4. Founder approves | admin `propertyai/frontend/src/app/ops/projects/[id]/page.tsx` -> Next rewrite `/portal-api/ops/*` -> `WorldSmith/src/app/api/ops/projects/[id]/decision/route.ts` | Sets `status = 'REVIEWING'`, `ops.workflowState = 'APPROVED_FOR_PROCESSING'`, approved dimensions / style / floors / finish. |
| 5a. Worker lists queue | `propertyai/floor_plan_reconstruction/worker.py` `run_once` -> `WorldSmith/src/app/api/worker/jobs/route.ts` | HMAC-signed GET (`PRODUCTION_BACKEND_SECRET`, single-use nonce in `worker_nonces`). Returns claimable projects with 1-hour signed download URLs (`src/lib/productionPayload.ts`). |
| 5b. Worker claims | `worker.py` `claim_job` -> `api/worker/jobs/[projectId]/claim/route.ts` | Read-modify-write: reads the project, checks `isWorkerClaimable` (`src/lib/workflow.ts`), then updates `status = 'ASSETS_RECEIVED'`, `ops.workflowState = 'WORKER_CLAIMED'`, lease 900 s. **Not atomic** (see section 6). |
| 6. Build | `worker.py` `process_one_job` -> `reconciled_pipeline.run_reconciled_reconstruction` (1 storey) or `building_pipeline.run_building_reconstruction` (2+ storeys) | Ingest (PDF rasterise, sheet classification) -> `ImprovedFloorPlanParser` -> scale gate (`ScaleConfirmationError`) -> room types -> `SceneRepairEngine` loop of `furnish_floor_plan` + `GeometryBuilder.build_geometry` (trimesh, writes `scene.glb`, `collision.json`, `room_graph.json`, `house_model.json`, `furniture.json`, `metadata.json`) + `SceneValidator.validate_scene`. |
| 7. Progress | `worker.py` `send_progress` -> `api/worker/jobs/[projectId]/progress/route.ts` | `status = 'PROCESSING'` while running; `REVIEWING` + `FAILED` / `NEEDS_SCALE_CONFIRMATION` on failure. |
| 8. Upload | `worker.py` `get_upload_urls` -> `api/worker/jobs/[projectId]/upload-urls/route.ts` | Signed upload URLs for `project-files/{project_id}/worker/{run_id}/{file}`; worker PUTs with `x-upsert: true`. |
| 9. Complete | `worker.py` `complete_job` -> `api/worker/jobs/[projectId]/complete/route.ts` | Verifies `scene.glb` exists, upserts the single `worlds` row (`status = 'review'`, `glb_path`), `status = 'INTERNAL_REVIEW'`, `ops.workflowState = 'QUALITY_INSPECTION'`. |
| 10. Founder QA + publish | admin `/ops/projects/[id]` -> `WorldSmith/src/app/api/ops/projects/[id]/publish/route.ts` | `worlds.status = 'ready'`, share slug, `projects.status = 'COMPLETED'`, `ops.workflowState = 'PUBLISHED'`. Reject sets `DRAFT`/`QA_FAILED`; requeue sets `REVIEWING`/`APPROVED_FOR_PROCESSING`. |
| 11. Client views | `src/app/(portal)/projects/[id]/world/page.tsx` | See section 5. |

## 2. Every place that writes project state

There is no `projects.state` column. State lives in two places that are written
together: `projects.status` (text, CHECK constraint in
`supabase/ops-worker-lifecycle.sql`) and `projects.visualization_scope.ops.workflowState`
(JSON, enumerated in `src/lib/workflow.ts`). Writers:

| Writer | status written | workflowState written |
|---|---|---|
| `src/lib/portal.ts:918-930` (client, create/reset draft) | `DRAFT` | (none) |
| `src/lib/portal.ts:966` `updateProject` (client, RLS limits to DRAFT/SUBMITTED) | caller-supplied | (none) |
| `src/app/api/production/request/route.ts` | `SUBMITTED` | `PENDING_REVIEW` |
| `src/app/api/portal/projects/[id]/dimensions/route.ts` | `REVIEWING` | (re-approval after client confirms scale) |
| `src/app/api/ops/projects/[id]/decision/route.ts` | `REVIEWING`, `DRAFT` | `APPROVED_FOR_PROCESSING`, `CHANGES_REQUESTED`, `REJECTED` |
| `src/app/api/ops/projects/[id]/publish/route.ts` | `COMPLETED`, `REVIEWING`, `DRAFT` | `PUBLISHED`, `APPROVED_FOR_PROCESSING`, `QA_FAILED` |
| `src/app/api/worker/jobs/[projectId]/claim/route.ts` | `ASSETS_RECEIVED` | `WORKER_CLAIMED` |
| `src/app/api/worker/jobs/[projectId]/progress/route.ts` | `PROCESSING`, `REVIEWING` | `PROCESSING`, `FAILED`, `NEEDS_SCALE_CONFIRMATION` |
| `src/app/api/worker/jobs/[projectId]/complete/route.ts` | `INTERNAL_REVIEW` | `QUALITY_INSPECTION` |
| `src/app/api/production/deliver/route.ts` (legacy push) | via `STAGE_TO_STATUS` in `src/lib/delivery.ts`, or `INTERNAL_REVIEW` | (none: writes `status` only, so the two fields can disagree) |
| `supabase/portal.sql:55-71` (one-off backfill) | legacy status mapping | (none) |
| `supabase/ops-worker-lifecycle.sql` | drops the old `projects_submitted` trigger | (none) |

The admin dashboard (`propertyai/frontend`) does not write `projects` directly;
it calls the website's `/api/ops/*` routes through its `/portal-api` rewrite.
The admin's older `src/lib/supabase/client.ts` (`NEXT_PUBLIC_SUPABASE_ANON_KEY`)
is used by the legacy `dashboard`/`tours` pages only: **unverified** whether
any of those pages still write to Supabase tables.

`processing_jobs` (one row per project, `unique(project_id)`) and `worlds` (one
row per project, `unique(project_id)`) are mutable and overwritten on every run.
Published outputs are therefore **not immutable** today.

## 3. Worker trigger paths

| | Path A: worker polling | Path B: engine intake |
|---|---|---|
| Entry | `worker.py --poll` (started by `scripts/start-creston.ps1` unless `-NoWorker`) | `intake.py` `_auto_sync_loop` every `INTAKE_AUTO_SYNC_SECONDS` (default 20 s), started with the engine |
| Reads | `GET /api/worker/jobs` | `GET /api/production/queue` (approved **and** pending-review submissions) |
| Builds with | `reconciled_pipeline` / `building_pipeline` | `main.py` `ReconstructionPipeline` via `_intake_start_build` -> `create_reconstruction`, **only when someone presses Build** (`POST /intake/requests/{id}/build`) |
| Claims | `POST /api/worker/jobs/{id}/claim` (lease) | **no claim at all** |
| Publishes | `upload-urls` + `complete` (QA staging) | `POST /intake/requests/{id}/deliver` -> `POST /api/production/deliver`, which returns 422 unless the website has `PRODUCTION_BACKEND_URL` set and then pulls the GLB from the engine (`src/lib/delivery.ts`) |

**Active path: A.** `start-creston.ps1` starts the worker by default, the admin
QA page reads the worker's `assetManifest`, and `deliver/route.ts` itself says
"Workers on NAT must use upload-urls + complete". Path B's auto-sync is also
running (it mirrors the queue into the engine's `requests.json` so staff can
see drawings), but its build/deliver half is a second, unclaimed way to build
the same project. Whether anyone still presses Build in the engine UI is
**unverified**.

Both paths can run at the same time today: nothing stops path B building a
project that path A has claimed.

## 4. Imports of `propertyai/backend` and `propertyai/reconstruction`

Searched every `.py`, `.ts`, `.tsx`, `.mjs`, `.ps1`, `.json`, `.yaml` and
Dockerfile in both repositories (excluding `venv`, `gpu_venv`, `node_modules`):

- **No file outside those two directories imports either of them.**
- `propertyai/reconstruction/main.py:145` imports its own sibling
  `reconstruction_pipeline` (internal).
- `propertyai/backend/main.py` imports its own `app.*` package (internal).
- `propertyai/render.yaml` deploys only `floor_plan_reconstruction`.
- `scripts/start-creston.ps1` starts only `floor_plan_reconstruction`.
- The admin frontend talks to port 8002 (`NEXT_PUBLIC_RECONSTRUCTION_URL`)
  and the website; nothing targets the old backend's port 8000.
- `propertyai/backend/venv` (10,581 files) is committed to git.

Conclusion: both are unused by the running system. They are moved to
`propertyai/legacy/` in Phase 1 (not deleted).

## 5. GLB generation entry point and Three.js loading path

GLB generation:

- Production path: `worker.py` -> `reconciled_pipeline.run_reconciled_reconstruction`
  (`reconciled_pipeline.py:410`) -> `GeometryBuilder.build_geometry`
  (`geometry_builder.py`), which exports `output/{run_id}/scene.glb` with
  trimesh. Multi-storey: `building_pipeline.run_building_reconstruction` ->
  `storey_assembly.py`.
- Legacy path: `main.py` `ReconstructionPipeline` (used by `/reconstructions`
  and intake Build).
- Optional post-process, not wired in: `WorldSmith/scripts/lighting/bake_lightmap.py`
  (Blender 4.2 `bpy`) bakes a lightmap into the GLB.

Three.js loading:

1. `src/app/(portal)/projects/[id]/world/page.tsx` reads the project's single
   `worlds` row with the browser client (`fetchWorld` in `src/lib/portal.ts`;
   RLS `worlds_select_own` only returns `status = 'ready'` rows of COMPLETED
   projects to clients).
2. `useSignedUrls` (`src/lib/use-signed-urls.ts`) signs `glb_path` and the
   sibling `collision.json` in `project-files`.
3. `src/components/portal/DeliveredWorld.tsx:729` `GLTFLoader().load(glbUrl)`,
   applying `extras.crestionLightmap` if present.
4. Shared links: `src/app/api/w/[slug]/route.ts` signs the same paths with the
   service role for `/share/[slug]` and `/embed/[slug]` (`SharedWorld.tsx`).
5. Admin QA preview: `propertyai/frontend/src/app/ops/projects/[id]/page.tsx`
   uses the website's viewer (`StagedModelPreview`).

## 6. Concurrency and idempotency today

- Claim is read-then-write over HTTP with no row lock: two workers that list
  the queue at the same time can both pass `isWorkerClaimable` and both
  "claim". The second write wins; both build. No `FOR UPDATE`, no RPC.
- Idempotency: same `runId` re-claim is accepted; `complete` is idempotent for
  the same `runId`. There is no idempotency key per drawing version.
- Retries: `attemptCount` is incremented but never capped.
- Errors: free text in `ops.workerError`; no codes.
- Uploads use `x-upsert: true`, so a run can overwrite its own outputs.

## 7. Secrets and service-role keys

| Secret | Where used | Exposure |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | WorldSmith server routes only (`src/lib/serverAuth.ts`, `api/*`), `scripts/set-staff-role.mjs` (local CLI) | Server-only. Not prefixed `NEXT_PUBLIC_`. Not in any browser bundle by code inspection. |
| `SUPABASE_SERVICE_ROLE_KEY` | `propertyai/backend/app/core/config.py` and `backend/.env.example` (legacy) | Legacy, unused. `backend/.env` exists on the laptop (gitignored, not read). |
| `PRODUCTION_BACKEND_SECRET` | website server, `worker.py`, `intake.py` | Shared HMAC secret on the laptop. Not a Supabase key, but it lets the holder call `/api/worker/*`, which acts with the service role on the server. |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | `.env.production` (committed) | Publishable `sb_publishable_` key: intended to be public. |
| Hard-coded Supabase project URL | `WorldSmith/src/lib/supabaseConfig.ts` fallback | Not a secret. It is the only Supabase project referenced anywhere, so it is treated as **production** (see DECISIONS.md D-004). |
| `GMAIL_APP_PASSWORD`, `STRIPE_*` | server only, values in gitignored `.env.local` | Not inspected (values not printed). |

No service-role key was found in client code, the admin dashboard, or the
engine. Values were never printed during this audit.

## 8. Other observations

- `.env.claude-test.local` exists at the WorldSmith root (gitignored).
- `propertyai/floor_plan_reconstruction/jobs.json` and `requests.json` are
  runtime stores tracked in git.
- `level_3_*`, `outputs/`, `multi_model/` training material sits beside
  production modules in `floor_plan_reconstruction`; out of scope here.
- Whether every SQL file in `supabase/` has actually been applied to the
  hosted project is **unverified** (no migration history table in the repo).
