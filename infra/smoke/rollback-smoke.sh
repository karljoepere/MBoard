#!/usr/bin/env bash
# Deploy and rollback smoke test (Milestone 12e, ADR-029): the real scripts/deploy.sh and
# scripts/rollback.sh against real containers.
#
#   previous release (its published images) → deploy the images built from this tree, whose tools
#   image also has one more migration → roll back with the snapshot the deploy printed
#
# proves that the restored database is at the previous migration, that the previous version starts,
# and that nothing newer is applied again.
#
#   infra/smoke/rollback-smoke.sh                       # images tagged local-smoke
#   MBOARD_SMOKE_VERSION=ci-123 infra/smoke/rollback-smoke.sh
#
# The previous release's images are pulled from GHCR (public); its tag must exist in this clone.
# A shim named `docker` adds the smoke override to every compose call, so the scripts run unchanged
# but on mboard_smoke_* volumes, and it only lets them remove the image made here for that purpose.
# It uses the same names as production-smoke.sh, so never run both at once; never run it on the
# production server.
set -Eeuo pipefail
export MSYS_NO_PATHCONV=1

cd "$(dirname "$0")/../.."
readonly VERSION=${MBOARD_SMOKE_VERSION:-local-smoke}
readonly PREVIOUS=${MBOARD_SMOKE_PREVIOUS:-v0.17.0}
readonly NEXT=v99.0.0 OLD=v0.0.1
readonly REGISTRY=ghcr.io/karljoepere/mboard
failures=0
started=$(date +%s)
# Git and Docker on Windows need C:/… paths (path conversion is off for the containers' sake).
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
SOURCE=$(native "$PWD")
WORK=$(native "$(mktemp -d)")

pass() { printf '  ok    %s\n' "$*"; }
problem() { printf '  FAIL  %s\n' "$*"; failures=$((failures + 1)); }
check() { local label=$1; shift; if "$@"; then pass "$label"; else problem "$label"; fi; }
section() { printf '\n== %s (%ss)\n' "$*" "$(($(date +%s) - started))"; }
# In the throwaway clone, with the shim first in the PATH.
on_server() { (cd "$WORK/server" && PATH="$(cd ../bin && pwd):$PATH" "$@"); }
compose() { on_server scripts/mboard-compose.sh "$@"; }
sql() { compose exec -T postgres psql -XAtq -v ON_ERROR_STOP=1 -U mboard_migrator -d mboard -c "$1"; }
origin() { git -C "$WORK/origin" -c user.name=Smoke -c user.email=smoke@example.invalid -c core.autocrlf=false "$@"; }

cleanup() {
  local code=$?
  if ((code != 0 || failures != 0)) && [[ -n ${MBOARD_SMOKE_KEEP_LOGS:-} ]]; then
    { cat "$WORK"/*.txt; compose logs --no-color; } >"$MBOARD_SMOKE_KEEP_LOGS" 2>&1 || true
  fi
  compose --profile tools down --volumes --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$REGISTRY"-{web,worker,tools}:"$NEXT" "$REGISTRY-web:$OLD" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

section "Previous release $PREVIOUS and this tree as the next one"
pids=()
for name in web worker tools; do
  docker pull --quiet "$REGISTRY-$name:$PREVIOUS" >/dev/null &
  pids+=($!)
done
for pid in "${pids[@]}"; do wait "$pid"; done
docker tag "$REGISTRY-web:$VERSION" "$REGISTRY-web:$NEXT"
docker tag "$REGISTRY-worker:$VERSION" "$REGISTRY-worker:$NEXT"
docker tag "$REGISTRY-web:$VERSION" "$REGISTRY-web:$OLD"
# One more migration than this tree has, so the way back always crosses one.
docker build --quiet --tag "$REGISTRY-tools:$NEXT" - >/dev/null <<DOCKERFILE
FROM $REGISTRY-tools:$VERSION
USER root
RUN cd /app/packages/db/migrations \
  && echo 'create table smoke_newer_schema (id integer);' >9999_smoke.sql \
  && node -e 'const fs=require("node:fs"),f="meta/_journal.json",j=JSON.parse(fs.readFileSync(f));j.entries.push({...j.entries.at(-1),idx:j.entries.length,when:Date.now(),tag:"9999_smoke"});fs.writeFileSync(f,JSON.stringify(j))'
USER mboard
DOCKERFILE

# The server's clone: the previous release's real tag, and this tree (also uncommitted) as $NEXT.
mkdir "$WORK/origin" "$WORK/bin"
git init --quiet --initial-branch=main "$WORK/origin"
origin fetch --quiet --depth 1 "$SOURCE" "refs/tags/$PREVIOUS:refs/tags/$PREVIOUS"
mapfile -t files < <(git ls-files -co --exclude-standard -- compose.production.yaml infra scripts .gitignore .gitattributes)
for file in "${files[@]}"; do
  [[ ! -f $file ]] || printf '%s\n' "$file"
done | tar -cf - -T - | (cd "$WORK/origin" && tar -xf -)
origin add --all
origin commit --quiet -m "next"
origin tag "$NEXT"
# The same Caddy files with a new header, and with a mistake.
echo 'header X-Smoke "reloaded"' >>"$WORK/origin/infra/caddy/hsts-off.caddy"
origin commit --quiet -am "changed Caddy file"
origin tag v99.0.1
echo 'not_a_directive' >>"$WORK/origin/infra/caddy/hsts-off.caddy"
origin commit --quiet -am "broken Caddy file"
origin tag v99.0.2
git -c core.autocrlf=false clone --quiet "$WORK/origin" "$WORK/server" 2>/dev/null
git -C "$WORK/server" config core.autocrlf false
git -C "$WORK/server" -c advice.detachedHead=false checkout --quiet "refs/tags/$PREVIOUS"

rand() { openssl rand -hex 24; }
cat >"$WORK/server/.env.production" <<ENVIRONMENT
MBOARD_DOMAIN=localhost:8443
RESEND_API_KEY=re_smoke_placeholder_not_a_key
MBOARD_DB_MIGRATOR_PASSWORD=$(rand)
MBOARD_DB_RUNTIME_PASSWORD=$(rand)
MBOARD_DB_WORKER_PASSWORD=$(rand)
BETTER_AUTH_SECRET=$(rand)$(rand)
MBOARD_INTERNAL_AUTH_SECRET=$(rand)$(rand)
RESTIC_REPOSITORY=/var/lib/mboard/work/restic-smoke
RESTIC_PASSWORD=$(rand)
B2_KEY_ID=unused
B2_APPLICATION_KEY=unused
ENVIRONMENT
echo "MBOARD_VERSION=$PREVIOUS" >"$WORK/server/.env.version"

{
  printf '#!/usr/bin/env bash\nreal=%q\noverride=%q\nremovable=%q\nhub=%q\nimages=%q\nhub_override=%q\n' \
    "$(command -v docker)" "$SOURCE/infra/smoke/compose.smoke.yaml" "$REGISTRY-web:$OLD" \
    "${MBOARD_SMOKE_HUB:-}" "$SOURCE/infra/smoke/hub-images.sh" "$WORK/hub.yaml"
  cat <<'SHIM'
if [[ $1 == image && $2 == rm && $3 != "$removable" ]]; then exit 0; fi
[[ $1 == compose ]] || exec "$real" "$@"
args=()
# Each release pins its own images, so the mirror override follows the checked-out compose file.
if [[ -n $hub ]]; then "$images" compose.production.yaml "$hub" >"$hub_override"; fi
for argument in "$@"; do
  # The images are here already; nothing was published as the next version.
  [[ $argument != pull ]] || exit 0
  args+=("$argument")
  if [[ $argument == compose ]]; then args+=(-p mboard-smoke); fi
  if [[ $argument == compose.production.yaml ]]; then
    args+=(-f "$override")
    if [[ -n $hub ]]; then args+=(-f "$hub_override"); fi
  fi
done
exec "$real" "${args[@]}"
SHIM
} >"$WORK/bin/docker"
chmod +x "$WORK/bin/docker"
config=$(compose config)
if grep -q 'mboard_production_\|mboard_postgres_data' <<<"$config" || ! grep -q mboard_smoke_postgres_data <<<"$config"; then
  echo "The smoke configuration would touch a non-smoke volume; refusing." >&2
  exit 1
fi

section "Start $PREVIOUS"
compose --profile tools down --volumes --remove-orphans >/dev/null 2>&1 || true
compose up -d --wait postgres >/dev/null 2>&1
compose run --rm migrate 2>/dev/null | tail -n 1
compose up -d --wait >/dev/null 2>&1
compose run --rm tools init-repository 2>/dev/null | tail -n 1
migrations=$(sql "select count(*) from drizzle.__drizzle_migrations")
owner=$(sql "insert into users (name, email, email_verified, role, application_access_enabled) values ('Smoke owner', 'smoke-owner@example.invalid', true, 'administrator', true) returning id")
sql "insert into sessions (id, expires_at, token, user_id) values (gen_random_uuid(), now() + interval '9 days', 'smoke', '$owner')"

section "Deploy the next version"
on_server scripts/deploy.sh "$NEXT" >"$WORK/deploy.txt" 2>&1 && deployed=0 || deployed=$?
check "deploy.sh succeeds (exit $deployed)" test "$deployed" = 0
((deployed == 0)) || tail -n 30 "$WORK/deploy.txt"
snapshot=$(sed -n "s|^ *scripts/rollback.sh $PREVIOUS \([0-9a-f]\{8\}\)\$|\1|p" "$WORK/deploy.txt" | head -n 1)
check "it prints the rollback command with the snapshot (${snapshot:-none})" test -n "$snapshot"
check "the new migration ran" test "$(sql "select to_regclass('smoke_newer_schema') is not null")" = t
check "it removed the release image older than the previous version" \
  bash -c 'grep -q "Removed the old image $1" "$0" && ! docker image inspect "$1" >/dev/null 2>&1' "$WORK/deploy.txt" "$REGISTRY-web:$OLD"
check "and kept the previous version's" docker image inspect --format ok "$REGISTRY-web:$PREVIOUS"

section "A changed Caddy file and a broken one"
# The checkout and the reload of a deploy, with the library it uses.
load() {
  on_server bash -c 'set -Eeuo pipefail; source scripts/lib/production.sh; checkout_tag "$1"; reload_caddy' _ "$1"
}
caddy_config() { compose exec -T caddy wget -q -O - http://127.0.0.1:2019/config/; }
load v99.0.1 >"$WORK/caddy.txt" 2>&1 || true
check "a changed Caddy file is loaded without a restart" grep -q reloaded <<<"$(caddy_config)"
if load v99.0.2 >>"$WORK/caddy.txt" 2>&1; then problem "a broken Caddy file is an error"; else pass "a broken Caddy file is an error"; fi
check "and the running configuration stays" grep -q reloaded <<<"$(caddy_config)"
load "$NEXT" >>"$WORK/caddy.txt" 2>&1

section "Roll back"
sql "update users set name = 'Entered after the backup'"
printf 'RESTORE mboard\n' | on_server scripts/rollback.sh "$PREVIOUS" "$snapshot" >"$WORK/rollback.txt" 2>&1 && rolled=0 || rolled=$?
check "rollback.sh succeeds (exit $rolled)" test "$rolled" = 0
((rolled == 0)) || tail -n 30 "$WORK/rollback.txt"
check "the database is at the previous release's migration ($migrations applied), without the newer table" \
  test "$(sql "select (select count(*) from drizzle.__drizzle_migrations) || '/' || coalesce(to_regclass('smoke_newer_schema')::text, 'none')")" = "$migrations/none"
check "it holds the data of the backup" test "$(sql "select name from users")" = "Smoke owner"
check "everyone is signed out" test "$(sql "select count(*) from sessions")" = 0
versions=$(docker ps --filter label=com.docker.compose.project=mboard-smoke --format '{{.Image}}' | sed -n "s|^$REGISTRY-||p" | sort | tr '\n' ' ')
check "the web, the worker and the backup service run as $PREVIOUS (got: $versions)" \
  test "$versions" = "tools:$PREVIOUS web:$PREVIOUS worker:$PREVIOUS "
check "the clone and .env.version are at $PREVIOUS" \
  test "$(git -C "$WORK/server" describe --tags --exact-match) $(cat "$WORK/server/.env.version")" = "$PREVIOUS MBOARD_VERSION=$PREVIOUS"
health=$(curl --silent --insecure --retry 5 --retry-all-errors https://localhost:8443/api/health || true)
check "the site is healthy" test "$health" = '{"status":"ok"}'

section "Result"
if ((failures > 0)); then
  echo "$failures check(s) failed."
  exit 1
fi
echo "All checks passed in $(($(date +%s) - started))s."
