# Runbook

All paths are on the founder's Windows laptop:

- WorldSmith is at `D:\Mac\project\WorldSmith`.
- propertyai is nested at `D:\Mac\project\WorldSmith\propertyai`.

Commands are PowerShell unless marked otherwise. Steps that change something
outside the laptop are marked **(production)**. Do those yourself, after a
backup.

## R-0 Get the branch

The work arrives as git bundles in `D:\Mac\project\WorldSmith\.migration-tmp\`.
Fetching a bundle only adds the branch. It does not touch your working tree or
your checked-out branch.

```
cd D:\Mac\project\WorldSmith
git -c maintenance.auto=false -c gc.auto=0 fetch .migration-tmp\ws-migration.bundle +migration/electron-admin:migration/electron-admin
cd propertyai
git -c maintenance.auto=false -c gc.auto=0 fetch ..\.migration-tmp\pai-migration.bundle +migration/electron-admin:migration/electron-admin
```

Look before switching: `git log --oneline master..migration/electron-admin`.
Both repositories have uncommitted work on the laptop. Commit or stash it
before `git checkout migration/electron-admin`.

## R-1 Local checks (no network writes)

```
# WorldSmith
cd D:\Mac\project\WorldSmith
npm ci
npm test                       # 44 node tests
npx tsc --noEmit
# Database migration on a throwaway local Postgres 15+ (WSL or Git Bash), never a hosted project
bash scripts/test-migrations.sh

# Engine
cd propertyai\floor_plan_reconstruction
.\gpu_venv\Scripts\python -m pytest tests\test_quality_gate.py tests\test_sidecar.py tests\test_engine_modules.py

# Blender pipeline (Blender 4.2.0 installed)
$env:CRESTON_BLENDER = "C:\Program Files\Blender Foundation\Blender 4.2\blender.exe"
cd ..; .\floor_plan_reconstruction\gpu_venv\Scripts\python -m pytest blender\tests      # 5 tests, ~2 min

# UE5 scripts (no Unreal needed)
.\floor_plan_reconstruction\gpu_venv\Scripts\python -m pytest ue5\tests                  # 12 tests

# Desktop app
cd desktop; npm ci; npm run typecheck; npm test                                            # 26 tests
```

## R-2 Apply the database migration (production)

1. In the Supabase dashboard, take a backup (Database → Backups) or run
   `pg_dump` of the `public` schema.
2. SQL editor: run `supabase/migrations/20261202_01_build_jobs_scene_versions.sql`.
   It is additive and idempotent: it creates new tables, functions, policies
   and the private `scenes` bucket, and changes no existing table.
3. Check that `select * from public.build_job_error_codes;` returns 14 rows.
4. Mark your own account as staff if it is not already:
   `node scripts/set-staff-role.mjs <your email> founder` (reads the service
   key from your local `.env.local`, server side only).

To undo, run `supabase/migrations/20261202_01_build_jobs_scene_versions.rollback.sql`.

## R-3 Website settings (production)

| Variable | Value | Meaning |
| --- | --- | --- |
| `BUILD_QUEUE` | `legacy` (default) or `jobs` | `jobs`: approvals enqueue `build_jobs`; worker.py receives nothing. |
| `SCENE_VERSION_DELIVERY` | unset, or `off` | `off`: pages ignore scene versions and use `worlds.glb_path`. |
| `DESKTOP_MIN_VERSION` | `0.1.0` | Older desktop apps refuse to claim. |
| `DESKTOP_LATEST_VERSION`, `DESKTOP_DOWNLOAD_URL` | optional | Shown in the app's Settings. |
| `INTAKE_BUILD_ENABLED`, `LEGACY_ENGINE_DELIVERY` | unset | Leave unset: the old build paths stay off. |

Start with `BUILD_QUEUE=legacy`, deploy, check that the site behaves exactly
as before, then switch to `jobs`.

## R-4 Desktop app on the build machine

```
cd D:\Mac\project\WorldSmith\propertyai\desktop
npm ci
npm run build
npm start                 # or: npm run dist  ->  release\Creston Admin Setup.exe
```

Settings on first run:

- website URL, Supabase URL and the **publishable** key (never the service key; the app refuses it);
- engine folder `...\propertyai\floor_plan_reconstruction` and its Python, `gpu_venv\Scripts\python.exe`;
- Blender `C:\Program Files\Blender Foundation\Blender 4.2\blender.exe`, pinned 4.2.0;
- lighting preset, material pack `creston-pbr-v1`, quality tier `standard`;
- optional: UE5 `...\UE_5.4\Engine\Binaries\Win64\UnrealEditor-Cmd.exe` pinned 5.4.4, delivery and stream URL.

**Settings → Test engine** must report the Python version, and the renderer
check must show the pinned Blender.

## R-5 First real build (the Definition of Done)

1. The client uploads a real plan on the website; the founder approves it.
   With `BUILD_QUEUE=jobs` this creates a `build_jobs` row.
2. Desktop app: sign in as staff, then **Claim and build next**. The job moves
   through parsing → reconstructing → furnishing → optimizing → validating →
   uploading → ready. The log shows the engine, Blender, the viewer frame rate
   on your GPU, and the gate.
3. The project detail shows the candidate: preset, material pack, tier and
   every gate check. **Publish** is enabled when the gate passed. Otherwise
   write a reason of 10 or more characters.
4. The client opens the project's 3D World page: it loads the published scene
   version from the `scenes` bucket. Share and embed links work too.
5. Check in Supabase that no row was edited by hand: `build_jobs.status = 'ready'`
   and `scene_versions.status = 'ready'`.

If the gate fails on `bake_clean`, raise the tier or samples. If it fails on
`viewer_performance`, check that the app ran on the NVIDIA GPU, not the
integrated one.

## R-6 First UE5 premium build (acceptance test for Phase 6)

1. Install UE 5.4.4. Open `propertyai\ue5\CrestonTemplate\CrestonTemplate.uproject`
   once in the editor so it builds its shaders.
2. Queue a premium job:
   `select public.enqueue_build_job('<project id>', 'ue5', 'premium-1');`
   (as staff in the SQL editor, or from the ops page once a button exists).
3. Desktop app: **Build next premium (UE5)**. Expect the `[ue5]` log lines
   `coordinate mapping x,y,h` and `saved level with N cameras`.
4. Open the per-job project in the editor (`<work>\<project>\<job>\ue5\project`).
   Look through each `Creston_View_*` camera. Tune `UE_PRESETS` in
   `ue5/creston_ue5_plan.py` if exposure or sun strength is off.
5. Publish the UE5 candidate. The client page offers the premium walkthrough
   download or link; the web scene stays the default.

Manual alternative: `propertyai\ue5\README.md`, section "Manual build".

## R-7 Rollback

| Symptom | Action |
| --- | --- |
| Clients see a broken or wrong scene | `SCENE_VERSION_DELIVERY=off` and redeploy. For projects published only as scene versions, re-publish the legacy output from the ops page. |
| Desktop builds misbehave | `BUILD_QUEUE=legacy` and redeploy; worker.py takes over again. |
| The database objects must go | Run the rollback SQL. Tables and the bucket stay; export before any manual drop. |
| Code must go | `git checkout master` / `updated`; the `pre-migration-backup` tags mark the starting point. |
