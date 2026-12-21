#!/usr/bin/env bash
# Production stack smoke test (Milestone 12a). Starts compose.production.yaml with a throwaway
# environment (infra/smoke/compose.smoke.yaml: own volumes and network, Caddy on
# https://localhost:8443 with its internal CA, no external request) and checks, end to end:
#
#   health, TLS through Caddy, the nonce CSP and security headers, static assets, that only Caddy
#   publishes a port, that a client's X-Forwarded-For is not trusted and two clients get separate
#   rate-limit buckets, the 25 MB request limit, a large export streamed through Caddy, that no log
#   contains a guest-link secret (also on an error), the worker heartbeat, and the operations
#   tooling: backup → restore drill, failure paths (wrong password, missing snapshot), the initial
#   transfer (refused on a non-empty target, then into an empty one with the cleanup) and the
#   disaster restore's typed confirmation.
#
#   infra/smoke/production-smoke.sh            # uses images tagged local-smoke
#   MBOARD_SMOKE_VERSION=ci-123 infra/smoke/production-smoke.sh
#   MBOARD_SMOKE_HUB=mirror.gcr.io infra/smoke/production-smoke.sh   # Docker Hub rate-limited
#
# Images: ghcr.io/karljoepere/mboard-{web,worker,tools}:<version>, built beforehand (never pulled
# or pushed here). Every volume is mboard_smoke_*; the script refuses to run otherwise and removes
# only those at the end. Never run it on the production server.
set -Eeuo pipefail
export MSYS_NO_PATHCONV=1

cd "$(dirname "$0")/../.."
readonly VERSION=${MBOARD_SMOKE_VERSION:-local-smoke}
readonly PROJECT=mboard-smoke
readonly NETWORK=mboard_smoke_internal
readonly TOOLS=ghcr.io/karljoepere/mboard-tools:$VERSION
readonly ORIGIN=https://localhost:8443
WORK=$(mktemp -d)
ENV_FILE=$WORK/smoke.env
if command -v cygpath >/dev/null; then ENV_FILE=$(cygpath -m "$ENV_FILE"); fi
started=$(date +%s)
failures=0

compose() {
  docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f compose.production.yaml \
    -f infra/smoke/compose.smoke.yaml "$@"
}
pass() { printf '  ok    %s\n' "$*"; }
problem() { printf '  FAIL  %s\n' "$*"; failures=$((failures + 1)); }
check() { local label=$1; shift; if "$@"; then pass "$label"; else problem "$label"; fi; }
section() { printf '\n== %s (%ss)\n' "$*" "$(($(date +%s) - started))"; }

cleanup() {
  local code=$?
  if ((code != 0 || failures != 0)) && [[ ${MBOARD_SMOKE_KEEP_LOGS:-} != "" ]]; then
    compose logs --no-color >"$MBOARD_SMOKE_KEEP_LOGS" 2>&1 || true
  fi
  compose --profile tools down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

rand() { openssl rand -hex "${1:-24}"; }
cat >"$ENV_FILE" <<EOF
MBOARD_VERSION=$VERSION
MBOARD_DOMAIN=localhost:8443
RESEND_API_KEY=re_smoke_placeholder_not_a_key
MBOARD_DB_MIGRATOR_PASSWORD=$(rand)
MBOARD_DB_RUNTIME_PASSWORD=$(rand)
MBOARD_DB_WORKER_PASSWORD=$(rand)
BETTER_AUTH_SECRET=$(rand 32)
MBOARD_INTERNAL_AUTH_SECRET=$(rand 32)
RESTIC_REPOSITORY=/var/lib/mboard/work/restic-smoke
RESTIC_PASSWORD=$(rand)
B2_KEY_ID=unused
B2_APPLICATION_KEY=unused
MBOARD_SMOKE_HUB=${MBOARD_SMOKE_HUB:-docker.io}
EOF

# Guard: every volume of this project must be a smoke volume.
if grep -q 'mboard_production_\|mboard_postgres_data' <<<"$(compose config)"; then
  echo "The smoke configuration would touch a non-smoke volume; refusing." >&2
  exit 1
fi

section "Start the stack"
compose --profile tools down --volumes --remove-orphans >/dev/null 2>&1 || true
compose up -d --wait postgres
compose run --rm migrate | tail -n 1
compose up -d --wait
compose ps --format '{{.Service}} {{.Status}}'

CA=$(compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt)

# Runs a script with $CURL (TLS verified against Caddy's internal CA, localhost → Caddy) from a
# client container with its own address on the internal network.
client() {
  local ip=$1 script=$2
  printf '%s\n' "$CA" | docker run --rm -i --network "$NETWORK" --ip "$ip" --entrypoint bash "$TOOLS" -c \
    "cat > /tmp/ca.crt; CURL='curl --silent --show-error --cacert /tmp/ca.crt --resolve localhost:8443:10.240.12.10'; $script"
}
sql() { compose exec -T postgres psql -XAtq -v ON_ERROR_STOP=1 -U mboard_migrator -d "${2:-mboard}" -c "$1"; }

section "Health, TLS and headers"
health=$(client 10.240.12.101 '$CURL -f '"$ORIGIN"'/api/health')
check "GET /api/health through Caddy with a verified certificate answers {\"status\":\"ok\"}" test "$health" = '{"status":"ok"}'

client 10.240.12.101 '$CURL -D /tmp/h -o /tmp/page '"$ORIGIN"'/login; cat /tmp/h; echo ----; cat /tmp/page' >"$WORK/login.txt"
headers=$(sed '/^----$/,$d' "$WORK/login.txt" | tr -d '\r')
page=$(sed '1,/^----$/d' "$WORK/login.txt")
csp=$(grep -i '^content-security-policy:' <<<"$headers" | cut -d' ' -f2-)
nonce=$(grep -o "'nonce-[A-Za-z0-9+/=_-]*'" <<<"$csp" | head -n1 | sed "s/'nonce-//; s/'$//")
check "the sign-in page answers 200" grep -q '^HTTP/[0-9.]* 200' <<<"$headers"
check "its CSP allows scripts only with a nonce" grep -q "script-src 'self' 'nonce-" <<<"$csp"
check "its CSP has no unsafe-inline or unsafe-eval for scripts" bash -c "! grep -o \"script-src[^;]*\" <<<\"\$0\" | grep -q unsafe" "$csp"
check "its CSP sets object-src, base-uri, frame-ancestors and form-action" \
  bash -c "grep -q \"object-src 'none'\" <<<\"\$0\" && grep -q \"base-uri 'none'\" <<<\"\$0\" && grep -q \"frame-ancestors 'none'\" <<<\"\$0\" && grep -q \"form-action 'self'\" <<<\"\$0\"" "$csp"
check "the page's scripts carry the header's nonce" grep -q "nonce=\"$nonce\"" <<<"$page"
check "X-Content-Type-Options: nosniff" grep -qi '^x-content-type-options: nosniff' <<<"$headers"
check "Referrer-Policy is set" grep -qi '^referrer-policy: ' <<<"$headers"
check "Permissions-Policy denies camera, microphone, geolocation, payment and USB" \
  bash -c "grep -i '^permissions-policy:' <<<\"\$0\" | grep -q 'camera=().*geolocation=().*microphone=().*payment=().*usb=()'" "$headers"
check "Cross-Origin-Opener-Policy: same-origin" grep -qi '^cross-origin-opener-policy: same-origin' <<<"$headers"
check "no Server or X-Powered-By header" bash -c "! grep -qi '^\(server\|x-powered-by\):' <<<\"\$0\"" "$headers"
check "no HSTS before it is turned on" bash -c "! grep -qi '^strict-transport-security:' <<<\"\$0\"" "$headers"

asset=$(grep -o '/_next/static/[^"]*\.js' <<<"$page" | head -n1)
asset_headers=$(client 10.240.12.101 '$CURL -o /dev/null -D - '"$ORIGIN$asset" | tr -d '\r')
check "a static asset ($asset) answers 200 with an immutable cache" \
  bash -c "grep -q '^HTTP/[0-9.]* 200' <<<\"\$0\" && grep -qi '^cache-control:.*immutable' <<<\"\$0\"" "$asset_headers"
dev=$(client 10.240.12.101 '$CURL -o /dev/null -w "%{http_code}" '"$ORIGIN"'/dev/mailbox')
check "the development mailbox is absent in production (404)" test "$dev" = 404

section "Only Caddy is published"
for service in postgres web worker; do
  ports=$(docker inspect --format '{{json .NetworkSettings.Ports}}' "$(compose ps -q "$service")")
  check "$service publishes no host port" bash -c "! grep -q HostPort <<<\"\$0\"" "$ports"
done
caddy_ports=$(docker inspect --format '{{json .NetworkSettings.Ports}}' "$(compose ps -q caddy)")
check "Caddy publishes 8443 on the host" grep -q '"HostPort":"8443"' <<<"$caddy_ports"
host_health=$(curl --silent --insecure "$ORIGIN/api/health" || true)
check "the host reaches the site only through Caddy (https://localhost:8443)" test "$host_health" = '{"status":"ok"}'
check "the host cannot reach PostgreSQL on 5432" bash -c '! (exec 3<>/dev/tcp/127.0.0.1/5432) 2>/dev/null'
check "the host cannot reach the web on 3000" bash -c '! (exec 3<>/dev/tcp/127.0.0.1/3000) 2>/dev/null'

section "Owner, upload limit and the streamed export"
password=$(rand 16)
hash=$(compose exec -T web node -e '
  const { scryptSync, randomBytes } = require("node:crypto");
  const salt = randomBytes(16).toString("hex");
  const key = scryptSync(process.argv[1].normalize("NFKC"), salt, 64, { N: 16384, r: 16, p: 1, maxmem: 128 * 16384 * 16 * 2 });
  process.stdout.write(salt + ":" + key.toString("hex"));' "$password")
owner=$(sql "insert into users (name, email, email_verified, role, application_access_enabled) values ('Smoke owner', 'smoke-owner@example.invalid', true, 'administrator', true) returning id")
sql "insert into accounts (account_id, provider_id, user_id, password) values ('$owner', 'credential', '$owner', '$hash')" >/dev/null
signin=$(client 10.240.12.101 '$CURL -D - -o /dev/null -H "origin: '"$ORIGIN"'" -H "content-type: application/json" --data "{\"email\":\"smoke-owner@example.invalid\",\"password\":\"'"$password"'\"}" '"$ORIGIN"'/api/auth/sign-in/email' | tr -d '\r')
cookie=$(grep -i '^set-cookie:' <<<"$signin" | sed 's/^[Ss]et-[Cc]ookie: //; s/;.*//' | paste -sd ';' -)
check "the owner signs in over HTTPS (Secure session cookie)" grep -qi '^set-cookie: __Secure-' <<<"$signin"

auth="-H 'cookie: $cookie' -H 'origin: $ORIGIN'"
vehicle=$(client 10.240.12.101 "\$CURL -f $auth -H 'content-type: application/json' --data '{\"registrationNumber\":null,\"vin\":null,\"model\":\"Smoke car\",\"chassis\":null,\"modelYear\":2020,\"engine\":null,\"fuelType\":\"gasoline\",\"preferredFuelGrade\":null,\"fuelTankLiters\":null,\"acquiredOn\":null,\"acquisitionKm\":null,\"acquisitionPriceEurCents\":null}' $ORIGIN/api/v1/vehicles" |
  sed -n 's/.*"id":"\([0-9a-f-]\{36\}\)".*/\1/p' | head -n1)
check "a vehicle is created through the API" test -n "$vehicle"

uploads=$(client 10.240.12.101 "
  for n in 1 2 3; do
    { printf '%%PDF-1.4\n'; head -c 18000000 /dev/urandom; printf '\n%%%%EOF\n'; } > /tmp/file.pdf
    \$CURL -o /dev/null -w '%{http_code} ' $auth -F target=factory_specification -F targetId=$vehicle -F 'file=@/tmp/file.pdf;type=application/pdf' $ORIGIN/api/v1/vehicles/$vehicle/attachments
  done
  head -c 27000000 /dev/zero > /tmp/large.bin
  \$CURL --http1.1 -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H 'origin: $ORIGIN' --data-binary @/tmp/large.bin $ORIGIN/api/auth/sign-in/email 2>/dev/null || true")
check "three 18 MB uploads pass through Caddy (got ${uploads% *})" test "${uploads% *}" = "201 201 201"
# Sign-in reads the whole body and has no limit of its own, so only Caddy's 25 MB limit answers 413.
check "a 27 MB request body is refused by Caddy's 25 MB limit (413; got ${uploads##* })" test "${uploads##* }" = 413

export_result=$(client 10.240.12.101 "\$CURL -o /tmp/export.zip --limit-rate 4M -w '%{http_code} %{time_starttransfer} %{time_total} %{size_download}' $auth $ORIGIN/api/v1/export; echo; tail -c 22 /tmp/export.zip | head -c 4 | od -An -tx1 | tr -d ' \n'")
read -r export_status first_byte total_time size <<<"$(head -n1 <<<"$export_result")"
eocd=$(tail -n1 <<<"$export_result")
check "the export answers 200 with a complete ZIP of $((size / 1000000)) MB" \
  bash -c '[[ $0 == 200 && $1 -gt 50000000 && $2 == 504b0506 ]]' "$export_status" "$size" "$eocd"
check "it streams: first byte after ${first_byte}s, download ${total_time}s at 4 MB/s, not cut off" \
  awk -v f="$first_byte" -v t="$total_time" 'BEGIN { exit !(f < 5 && t > 10) }'

section "Client addresses and rate-limit buckets"
link=$(client 10.240.12.101 "\$CURL -f $auth -H 'content-type: application/json' --data '{\"name\":\"Smoke\",\"vehicleId\":\"$vehicle\",\"expiresInDays\":1,\"include\":{\"vin\":false,\"history\":true,\"maintenance\":false,\"modifications\":false,\"wheelsTires\":false,\"factory\":false,\"costs\":false,\"documents\":false,\"photoPlaces\":false},\"albumIds\":[]}' $ORIGIN/api/v1/guest-links")
secret=$(sed -n 's|.*/share/\([A-Za-z0-9_-]\{20,\}\)".*|\1|p' <<<"$link")
check "a guest link is created" test -n "$secret"
opened=$(client 10.240.12.101 "\$CURL -o /dev/null -w '%{http_code}' $ORIGIN/share/$secret")
check "the guest link opens (303 to /share)" test "$opened" = 303

wrong=$(rand 32)
spoofed=$(client 10.240.12.102 "for i in \$(seq 1 21); do \$CURL -o /dev/null -w '%{http_code} ' -H \"x-forwarded-for: 198.51.100.\$i\" $ORIGIN/share/$wrong\$i; done")
check "a spoofed X-Forwarded-For does not escape the limit: 20 × 404, then 429" \
  test "$spoofed" = "$(printf '404 %.0s' $(seq 1 20))429 "
other=$(client 10.240.12.103 "\$CURL -o /dev/null -w '%{http_code}' $ORIGIN/share/${wrong}x")
check "another client address has its own bucket (404, not 429)" test "$other" = 404

section "No access log and no secret in any log"
compose stop web >/dev/null
while_down=$(client 10.240.12.104 "\$CURL -o /dev/null -w '%{http_code}' $ORIGIN/share/${wrong}down")
check "with the web stopped Caddy answers 502" test "$while_down" = 502
compose start web >/dev/null
compose up -d --wait web >/dev/null
compose logs --no-color >"$WORK/all.log" 2>&1
check "no log line contains a guest-link secret (valid, invalid or during the error)" \
  bash -c "! grep -q -e \"\$1\" -e \"\$2\" \"\$0\"" "$WORK/all.log" "$secret" "$wrong"
check "Caddy writes no access log" bash -c "! grep -q 'http.log.access' \"\$0\"" "$WORK/all.log"
check "Caddy's error log has the 502, without its URI" \
  bash -c "grep 'http.log.error' \"\$0\" | grep -q '\"status\":502' && ! grep 'http.log.error' \"\$0\" | grep -q '\"uri\"'" "$WORK/all.log"
check "no log line contains the session cookie" bash -c "! grep -qF \"\$1\" \"\$0\"" "$WORK/all.log" "${cookie#*=}"

section "Worker heartbeat"
seen=$(sql "select last_seen_at is not null and version = '$VERSION' from operations_status where component = 'worker'")
check "the worker recorded its heartbeat with version $VERSION" test "$seen" = t

section "Backup and restore drill"
compose run --rm tools init-repository | tail -n 1
compose run --rm tools backup | tail -n 1
backup=$(sql "select last_success_at is not null, backup_bytes > 50000000 from operations_status where component = 'backup'")
check "the backup succeeded and recorded its size" test "$backup" = "t|t"
drill=$(compose run --rm tools restore-drill --cleanup 2>&1 || true)
check "the restore drill passes (counts, checksums, files)" grep -q "Restore drill PASSED" <<<"$drill"
check "the drill compared row counts and checksums" grep -q "Row counts and checksums match" <<<"$drill"
check "the drill found the stored files consistent" grep -q "Storage is consistent" <<<"$drill"
before=$(compose run --rm tools counts)
if compose run --rm -e RESTIC_PASSWORD=wrong-password tools restore-drill >"$WORK/wrong.txt" 2>&1; then
  problem "a wrong restic password fails the drill"
else pass "a wrong restic password fails the drill"; fi
if compose run --rm tools restore-drill --snapshot deadbeef >"$WORK/missing.txt" 2>&1; then
  problem "a missing snapshot fails the drill"
else pass "a missing snapshot fails the drill"; fi
check "the failed drills left no drill database" test "$(sql "select count(*) from pg_database where datname like 'mboard_drill_%'")" = 0
check "the failed drills changed nothing in the source" test "$before" = "$(compose run --rm tools counts)"

section "Initial transfer"
compose run --rm -e MBOARD_TRANSFER_SOURCE_DB=mboard tools transfer-export | tail -n 1
if compose run --rm tools initial-transfer >"$WORK/refused.txt" 2>&1; then
  problem "the initial transfer refuses a target that has an account"
else
  check "the initial transfer refuses a target that has an account" grep -q "only fills an empty production database" "$WORK/refused.txt"
fi
compose stop web worker >/dev/null
sql "drop database mboard" postgres
sql "create database mboard owner mboard_migrator" postgres
sql "revoke connect on database mboard from public; grant connect on database mboard to mboard_app, mboard_worker" postgres
compose run --rm migrate | tail -n 1
compose run --rm --entrypoint bash tools -c 'find /var/lib/mboard/storage -mindepth 1 -delete'
transfer=$(compose run --rm tools initial-transfer 2>&1 || true)
check "the initial transfer fills the empty target" grep -q "Initial transfer finished" <<<"$transfer"
check "it removed the sessions after the restore" grep -q "Removed 1 session(s)" <<<"$transfer"
check "the transferred files are consistent" grep -q "Storage is consistent" <<<"$transfer"
check "the owner, the vehicle and the three files arrived" \
  test "$(sql "select (select count(*) from users) || '/' || (select count(*) from vehicles) || '/' || (select count(*) from attachments)")" = "1/1/3"
compose up -d --wait >/dev/null
stale=$(client 10.240.12.101 "\$CURL -o /dev/null -w '%{http_code}' $auth $ORIGIN/api/v1/vehicles")
check "the old session no longer works after the transfer (401)" test "$stale" = 401

section "Disaster restore confirmation"
compose stop web worker >/dev/null
if printf 'restore\n' | compose run --rm -T tools disaster-restore >"$WORK/unconfirmed.txt" 2>&1; then
  problem "the disaster restore refuses without the typed confirmation"
else
  check "the disaster restore refuses without the typed confirmation" grep -q "Not confirmed; nothing was changed" "$WORK/unconfirmed.txt"
fi
restored=$(printf 'RESTORE mboard\n' | compose run --rm -T tools disaster-restore 2>&1 || true)
check "with the confirmation it restores the latest daily snapshot" grep -q "Disaster restore finished" <<<"$restored"
check "the restored data and files are consistent" \
  bash -c 'grep -q "Storage is consistent" <<<"$0" && [[ $(grep -c "^  users *1$" <<<"$0") -ge 1 ]]' "$restored"
compose up -d --wait >/dev/null
health=$(client 10.240.12.101 '$CURL -f '"$ORIGIN"'/api/health')
check "the site is healthy again" test "$health" = '{"status":"ok"}'

section "Result"
if ((failures > 0)); then
  echo "$failures check(s) failed."
  exit 1
fi
echo "All checks passed in $(($(date +%s) - started))s."
