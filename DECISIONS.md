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
