#!/usr/bin/env bash
# Applies the build-job migration to a throwaway local Postgres and runs its
# behaviour tests, including a two-connection claim race. Needs Postgres 15+
# binaries (initdb, pg_ctl, psql). Never points at a hosted project.
#   bash scripts/test-migrations.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PGBIN="${PGBIN:-$(dirname "$(command -v initdb 2>/dev/null || ls /usr/lib/postgresql/*/bin/initdb | tail -1)")}"
WORK="$(mktemp -d)"
PORT="${PGPORT_TEST:-54331}"
cleanup() { "$PGBIN/pg_ctl" -D "$WORK/data" stop -m fast >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
"$PGBIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"$PGBIN/pg_ctl" -D "$WORK/data" -o "-p $PORT -k $WORK" -l "$WORK/log" start >/dev/null
PSQL=(psql -h "$WORK" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q)
"${PSQL[@]}" -c "create database t"
"${PSQL[@]}" -d t -f "$ROOT/supabase/tests/supabase_stub.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261202_01_build_jobs_scene_versions.sql"
# Applying twice must be harmless (idempotent migration).
"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261202_01_build_jobs_scene_versions.sql"
"${PSQL[@]}" -d t -f "$ROOT/supabase/tests/build_jobs.test.sql"

# Claim race: 20 queued jobs, 8 concurrent workers each claiming in a loop.
# Every job must be claimed exactly once.
"${PSQL[@]}" -d t <<'SQL'
select set_config('request.jwt.claim.role', 'service_role', false);
insert into public.profiles (id, role) values ('00000000-0000-0000-0000-0000000000ff', 'client') on conflict do nothing;
insert into public.projects (id, owner_id, name)
  select gen_random_uuid(), '00000000-0000-0000-0000-0000000000ff', 'race-' || g from generate_series(1, 20) g;
select count(*) as queued from (select public.enqueue_build_job(p.id, 'threejs', 'race') from public.projects p where p.name like 'race-%') q;
SQL
for w in 1 2 3 4 5 6 7 8; do
  ( for i in 1 2 3 4 5 6; do
      "${PSQL[@]}" -d t -At -c "select set_config('request.jwt.claim.role','service_role',false); select id from public.claim_next_build_job('race-worker-$w');" | tail -n +2
    done ) > "$WORK/claims-$w.txt" &
done
wait
TOTAL=$(cat "$WORK"/claims-*.txt | grep -c . || true)
UNIQUE=$(cat "$WORK"/claims-*.txt | grep . | sort -u | wc -l)
echo "claim race: $TOTAL claims, $UNIQUE distinct jobs"
[ "$TOTAL" = "20" ] && [ "$UNIQUE" = "20" ] || { echo "CLAIM RACE FAILED"; exit 1; }

"${PSQL[@]}" -d t -f "$ROOT/supabase/migrations/20261202_01_build_jobs_scene_versions.rollback.sql"
echo "migration, behaviour tests, claim race and rollback: OK"
