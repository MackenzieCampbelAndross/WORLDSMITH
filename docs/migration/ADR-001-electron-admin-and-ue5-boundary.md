# ADR-001: Electron admin app, Python sidecar, external Blender and UE5

Status: accepted (2 December 2026). Supersedes nothing. Decisions log: `DECISIONS.md`.

## Context

Creston Labs had two ways to build a client's scene from an approved drawing:

- a worker loop (`worker.py`) driven by the website;
- the engine's own intake Build/Deliver.

They could race, they wrote mutable files into `project-files`, and the GLB
the client saw was whatever was written last (AUDIT.md sections 3 and 5). The
founder wants:

- builds on their own GPU machine;
- a proper admin app;
- Blender-quality scenes in the web viewer;
- an optional premium path in Unreal Engine 5.

The client side must stay a website.

## Decision

1. **Client stays web-only.** Next.js 16 and the existing Three.js viewer
   (`DeliveredWorld.tsx`). It loads only `ready` scene versions, through
   server-signed URLs. No UE5 dependency: a UE5 version is offered as a link
   or download.
2. **Admin becomes an Electron + React + TypeScript app** (`propertyai/desktop`,
   electron-builder). Tauri was considered and rejected by the founder:
   - the team's stack is already TypeScript;
   - Electron ships the same Chromium and three.js the client uses, which makes
     the in-app reference viewer exact.
3. **The Python engine stays Python, as a sidecar** (`sidecar.py`). It is a
   JSON-lines protocol over stdio, not a local HTTP server: no port, no
   firewall prompt, and it dies with the app (D-015). It is not bundled into
   the installer (D-016).
4. **Blender and UE5 are external child processes, never embedded.**
   - Blender 4.2.0: `blender --factory-startup -b --python build_scene.py`.
   - UE5 5.4.4: `UnrealEditor-Cmd <project> -run=pythonscript -script=creston_import.py`,
     then `RunUAT BuildCookRun`.
   - Exact versions are pinned; a mismatch refuses the build
     (`RENDERER_VERSION_MISMATCH`).
5. **No service-role key leaves the server.** The desktop app signs in as a
   staff user with the publishable key and calls RPCs with that JWT. Signed
   upload and download URLs come from website routes that check staff (D-014).
   Settings refuse anything that looks like a service key.
6. **The database owns the job lifecycle.**
   - Lifecycle: `build_jobs` queued → claimed → parsing → reconstructing →
     furnishing → optimizing → validating → uploading → ready | failed.
   - Atomic claims use `FOR UPDATE SKIP LOCKED` with a lease.
   - 14 structured error codes; at most 3 attempts.
   - `scene_versions` are immutable: a trigger guards content, and uploads
     never upsert.
   - A build creates a `candidate`; a staff publish makes it `ready`. A failed
     quality gate needs a written override (D-008, D-009, D-017).
7. **UE5 boundary.**
   - UE5 consumes the same `scene_spec.json` and the same Blender-built GLB
     (D-025), in a fixed template copied per job.
   - It produces `ue5_build.zip` (packaged) or `ue5_stream.json` (Pixel
     Streaming), recorded as a scene version with `renderer = 'ue5'`.
   - Premium jobs have their own queue. A standard build never checks, waits
     on or fails because of Unreal (D-026).
   - Manual UE5 builds are allowed at first (`propertyai/ue5/README.md`).

## Boundaries

```
Client browser ── Next.js (WorldSmith) ──┬── Supabase (Postgres + Storage)
                                         │      build_jobs, scene_versions, RPCs, private `scenes` bucket
Desktop app (Electron, staff JWT) ───────┘
   ├─ main process: api.ts, buildRunner.ts, uploadQueue.ts, sidecar.ts, blender.ts, ue5.ts, optimizeGlb.ts
   ├─ renderer: React admin UI (sandboxed, contextIsolation)
   ├─ hidden window: reference viewer harness (same three.js and render rules as the client)
   ├─ child: python sidecar.py → engine/ (plan_parser … exporter) → plan.json, scene_spec.json
   ├─ child: blender (pinned) → build_scene.py → scene.glb, validation.json, lightmaps
   └─ child: UnrealEditor-Cmd / RunUAT (pinned, optional) → ue5_build.zip | ue5_stream.json
```

| Module | Owns | Must not |
| --- | --- | --- |
| WorldSmith website | Auth, org scoping, approvals, signed URLs, publish route, client viewer | Build scenes; hold build state outside the database |
| Supabase | Queue, leases, immutability, publish rule, RLS | Be written with a service key from a client or the desktop app |
| Desktop main process | Claiming, orchestration, uploads, retries | Embed Blender or UE5; store secrets beyond the staff session |
| Engine (Python) | Drawing → plan.json → scene_spec.json, collision.json | Know about storage, Supabase or renderers |
| Blender scripts | scene_spec → materials, architecture, bake, GLB, validation | Change geometry the plan did not ask for |
| UE5 scripts | Blender GLB + scene_spec → level, package or stream | Be required for a standard build |

## Consequences

- Builds need the founder's machine, or another staff machine, to be on.
  The queue simply waits; leases expire and jobs are re-claimed.
- Rolling back is an environment switch (`BUILD_QUEUE=legacy`) plus not
  publishing scene versions; the legacy worker path still works (MIGRATION_PLAN.md).
- The engine's Python environment is a separate install on the build machine.
- UE5 quality is reviewed by a person; the automated gate covers the web scene only.
