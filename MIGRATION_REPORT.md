# Migration report: Electron admin, Blender pipeline, UE5 premium path

Date: 2 December 2026. Branch `migration/electron-admin` in WorldSmith and in
propertyai. Commits are local only: nothing has been pushed, merged, deployed
or applied to the hosted Supabase project.

Companion documents:

| Document | Where |
| --- | --- |
| Decisions D-001 to D-027 | `DECISIONS.md` |
| Phase 0 audit | `AUDIT.md` |
| Architecture decision | `docs/migration/ADR-001-electron-admin-and-ue5-boundary.md` |
| Plan, rollback, schema and RPCs | `docs/migration/MIGRATION_PLAN.md` |
| Exact commands | `docs/migration/RUNBOOK.md` |
| Visual quality (sections 1 to 13) | `propertyai/VISUAL_QUALITY_REPORT.md` |
| UE5 path | `propertyai/ue5/README.md` |
| Benchmark images | `propertyai/docs/visual-benchmark/` |

## Bottom line

Every piece of the Definition of Done is built and tested separately:

- a plan uploaded on the web;
- a job claimed by Electron;
- a build with Blender;
- validation;
- an immutable scene version;
- the scene opened in the Three.js viewer;
- a UE5 scene from the same scene_spec.

**The full chain has not run end to end against the real Supabase project.**
That needs the database migration applied to production (R-2 in the runbook),
which the rules reserve for you. The first real build (runbook R-5) is the
acceptance test. Likewise, the UE5 import script has only run against a
stand-in for Unreal's Python API; the first run on UE 5.4.4 is R-6.

## Completed, by phase

| Phase | Done | Commits |
| --- | --- | --- |
| 0 Audit | Upload-to-GLB flow mapped file by file. Found that the committed engine did not start without the laptop's uncommitted files. | WS `881e73a` |
| 1 Stabilise | One build trigger (the others return 410 behind flags). Atomic claims, including a compare-and-set on the legacy route. At most 3 attempts. 14 error codes. `build_jobs` and immutable `scene_versions` with RPCs and RLS. Non-upserting, retried uploads. Legacy directories moved to `propertyai/legacy/`. | WS `0a20d31`; PAI `1a31da8`, `d7e4937` |
| 2 Engine split | Six typed stages (`engine/`) wrapping the original code, with identical results on the benchmark villa. | PAI `a472d7b` |
| 3 Schemas | `contracts/v1`: plan, scene_spec, catalogue_item, plus migration notes. | PAI `ac161bf` |
| 4 Electron app | React admin UI (staff only); sidecar over stdio; Blender and UE5 runners with version pins; persisted upload queue; asset cache; forced minimum version; settings refuse service keys. | PAI `3d705e4`; WS `fc19a57` |
| 5 Blender | Template, 28 PBR materials (also as a Blender asset library), architectural detail, Cycles bake, GLB export, validation. Then the visual-quality layer: meshopt optimiser, reference viewer harness, 26-check quality gate, per-room visual regression. | PAI `7517afa`, `07a7d0b`, and the reports commit |
| 6 UE5 | Fixed template pinned to 5.4.4. Import script reading the same scene_spec and Blender GLB. Premium queue in the desktop app. RunUAT packaging, or a Pixel Streaming descriptor. | PAI `5ff4312` |
| 7 Web client | Owner-checked scene route; share and embed links prefer scene versions. Viewer: meshopt, Creston render settings, lightmap pages, UE5 link or download. Legacy fallback, plus the `SCENE_VERSION_DELIVERY=off` switch. | WS `83cef1b` and the reports commit |

## Skipped or partial, and why

| Item | Why |
| --- | --- |
| Applying the migration, setting env vars, deploying | Production changes are reserved for you (rules; D-004). |
| End-to-end run on real data | Needs the above. Each link is tested with fakes and fixtures instead. |
| External golden references | Each licence needs a person to check it. The table and sources are prepared (`docs/visual-benchmark`). |
| KTX2 textures | `toktx` not available (D-022). |
| Frame rate on real hardware | The container only has a software renderer. The gate measures on the build machine's GPU (D-021). |
| Standard-tier bake | About 50 minutes on the container's CPU. Draft tier ran instead, and the gate correctly fails it on noise (D-027). |
| UE5 on a real engine | No Unreal in the container. |
| UE5 flythrough video, automated UE5 visual gate | Not built (D-026). The web client already handles a `video` delivery. |
| Bundled engine in the installer | Several GB of Python and GPU wheels (D-016). |
| Retiring worker.py and legacy routes | Kept, disabled behind flags, until the new path has run in production. |
| Roof, facade and stairs | The engine does not produce them; out of scope for this migration. |

## Assumptions

- The only Supabase project is production (D-004).
- `org_id = coalesce(company_id, owner_id)` (D-010).
- The drawing version is the fingerprint of the plan files (D-011).
- Staff roles are `staff`, `founder` and `admin`, from `app_metadata` or
  `profiles.role`, as the site already does.
- Build machine: Windows with an NVIDIA GPU. Pins are Blender 4.2.0 and
  UE 5.4.4; change them in `desktop/src/main/settings.ts`.
- UE5 lighting values (lux, EV100, lumens per watt) are starting points to tune
  on that machine.

## Test results (2 December 2026, in the container)

| Suite | Result |
| --- | --- |
| WorldSmith node tests (`npm test`) | 44 passed |
| WorldSmith typecheck; lint on changed files | Clean. Lint errors remain in untouched files (`Section03Showcase.tsx`, `PortalShell.tsx`, `dashboard/page.tsx`). |
| Database migration on local Postgres 16 (`scripts/test-migrations.sh`) | Passed: behaviour tests including the new UE5 queue test; idempotent re-apply; 20 jobs and 8 concurrent workers gave 20 claims of 20 distinct jobs; rollback |
| Desktop (`npm test`, typecheck, build) | 26 passed; clean |
| Quality gate and sidecar (pytest) | 19 passed |
| Blender pipeline (`blender/tests`, bpy 4.2.0) | 5 passed in 113 s |
| UE5 scripts (`ue5/tests`) | 12 passed |
| Engine full suite | 322 passed, 40 failed, 2 errors, 19 skipped. **The same 40 failures and 2 errors occur at the pre-migration snapshot `1a31da8`** in this container (missing PaddleOCR and laptop-only test assets), so none are introduced by the migration. |
| Villa build at draft tier | Plan conformance passed; 24 of 26 gate checks passed. Failures: `bake_clean` and `viewer_performance`, both expected (VISUAL_QUALITY_REPORT.md). |
| Client viewer with a Creston GLB | Loaded in the real `DeliveredWorld` under Next dev with no console errors (`docs/visual-benchmark/villa-web-viewer-dollhouse.jpg`) |

## Exact commands

See `docs/migration/RUNBOOK.md`: R-0 fetch, R-1 local checks, R-2 migration,
R-3 env, R-4 desktop app, R-5 first build, R-6 first UE5 build, R-7 rollback.

## Remaining work

1. Apply the migration and set `BUILD_QUEUE=jobs` after a backup (R-2, R-3).
2. Run R-5 on a real client plan at standard tier on the NVIDIA laptop; check
   that the gate passes with a real frame-rate measurement.
3. Run R-6 on UE 5.4.4, then tune `UE_PRESETS`.
4. Add golden references with licences; add KTX2 once `toktx` is installed.
5. Add a "queue premium build" button to the ops page (today it is one SQL call).
6. Once the new path has run cleanly for a while, remove worker.py and the
   disabled legacy routes, as a separate reviewed change.
7. Fix the pre-existing engine test failures, and the lint errors in untouched
   site files.

## Risks

| Risk | Mitigation |
| --- | --- |
| The migration misbehaves on the hosted database | It is additive and idempotent; tested on Postgres 16 with a Supabase stub; backup first; rollback SQL. |
| A Creston GLB looks different in the client viewer than in the harness | Both share the render rules (D-024). Verified loading in the real viewer; the brightness calibration is fitted on one scene only. |
| UE5 API differences across engine versions | Exact pin. The coordinate mapping is chosen from the imported bounds, and a misplaced import is refused. A first real run is required. |
| Builds depend on one machine being on | Leases expire and jobs are re-claimed; the queue waits safely. |
| Next.js 16.4.2 | `next dev` printed a known-vulnerability advisory for this version. The upgrade was not made here; check `npm audit` and upgrade in a separate change. |
| Uncommitted work on the laptop | The branches are fetched, never checked out over your work (D-001). Commit or stash before switching. |
