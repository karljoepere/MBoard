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
#   disaster restore's typed confirmation. M12b: a two-factor sign-in through Caddy (setup, code
#   step, no secret in any log), a restore drill with two-factor on, and reset-two-factor.
#   M12e: the containers' limits, the real backup scheduler (also on a day when the clocks change),
#   the disaster restore's summary, its refusals (failed safety dump, empty or newer snapshot) and
#   its sign-out, and the off-server copy. M12f: the data alarm without and with its Healthchecks
#   URL (a stub inside the stack), and its failure for a connection that receives nothing.
#   M12g: sign-in limits for two client addresses, a database error that leaves no token in a log,
#   and withdraw-access / restore-access with the person's session and guest link.
#   Deploy and rollback: rollback-smoke.sh; the ops script's own rules: ops-tests.sh.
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
readonly PING=mboard-smoke-ping
WORK=$(mktemp -d)
ENV_FILE=$WORK/smoke.env
if command -v cygpath >/dev/null; then ENV_FILE=$(cygpath -m "$ENV_FILE"); fi
started=$(date +%s)
failures=0

files=(-f compose.production.yaml -f infra/smoke/compose.smoke.yaml)
if [[ -n ${MBOARD_SMOKE_HUB:-} ]]; then
  infra/smoke/hub-images.sh compose.production.yaml "$MBOARD_SMOKE_HUB" >"$WORK/hub.yaml"
  hub=$WORK/hub.yaml
  if command -v cygpath >/dev/null; then hub=$(cygpath -m "$hub"); fi
  files+=(-f "$hub")
fi

compose() {
  docker compose -p "$PROJECT" --env-file "$ENV_FILE" "${files[@]}" "$@"
}
pass() { printf '  ok    %s\n' "$*"; }
problem() { printf '  FAIL  %s\n' "$*"; failures=$((failures + 1)); }
check() { local label=$1; shift; if "$@"; then pass "$label"; else problem "$label"; fi; }
section() { printf '\n== %s (%ss)\n' "$*" "$(($(date +%s) - started))"; }
# Two outputs of `tools counts`; prints the lines that differ (table names and row counts only).
same_counts() {
  if [[ -n $1 && $1 == "$2" ]]; then return 0; fi
  printf '        rows per table, before (-) and after (+):\n'
  diff -U0 <(printf '%s\n' "$1") <(printf '%s\n' "$2") | sed -n '3,${/^@@/!s/^/        /p;}'
  return 1
}

cleanup() {
  local code=$?
  docker rm -f "$PING" >/dev/null 2>&1 || true
  if ((code != 0 || failures != 0)) && [[ ${MBOARD_SMOKE_KEEP_LOGS:-} != "" ]]; then
    compose logs --no-color >"$MBOARD_SMOKE_KEEP_LOGS" 2>&1 || true
  fi
  compose --profile tools down --volumes --remove-orphans >/dev/null 2>&1 || true
  docker volume rm -f mboard_smoke_offsite >/dev/null 2>&1 || true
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
EOF

# Guard: every volume of this project must be a smoke volume.
if grep -q 'mboard_production_\|mboard_postgres_data' <<<"$(compose config)"; then
  echo "The smoke configuration would touch a non-smoke volume; refusing." >&2
  exit 1
fi

section "Start the stack"
docker rm -f "$PING" >/dev/null 2>&1 || true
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

section "Two-factor sign-in through Caddy"
member=$(sql "insert into users (name, email, email_verified, role, application_access_enabled) values ('Smoke member', 'smoke-2fa@example.invalid', true, 'member', true) returning id")
sql "insert into accounts (account_id, provider_id, user_id, password) values ('$member', 'credential', '$member', '$hash')" >/dev/null
# The client acts as the browser and the authenticator app (RFC 6238 from the setup key).
two_factor_script=$(cat <<'SCRIPT'
J='content-type: application/json'; O='origin: __ORIGIN__'
totp() { node -e '
  const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, value = 0; const key = [];
  for (const c of process.argv[1]) { value = (value << 5) | a.indexOf(c); bits += 5;
    if (bits >= 8) { key.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const d = require("node:crypto").createHmac("sha1", Buffer.from(key)).update(counter).digest();
  process.stdout.write(String((d.readUInt32BE(d[19] & 15) & 0x7fffffff) % 1000000).padStart(6, "0"));' "$1"; }
call() { $CURL -c /tmp/$1 -b /tmp/$1 -D /tmp/$1.h -o /tmp/$1.body -w '%{http_code}' -H "$J" -H "$O" --data "$3" __ORIGIN__/api/auth$2; }
signin() { call $1 /sign-in/email '{"email":"smoke-2fa@example.invalid","password":"__PASSWORD__"}'; }
echo "signin=$(signin owner)"
echo "enable=$(call owner /two-factor/enable '{"password":"__PASSWORD__"}')"
echo "cache=$(grep -i '^cache-control:' /tmp/owner.h | tr -d '\r' | cut -d' ' -f2-)"
key=$(sed -n 's/.*secret=\([A-Z2-7]*\).*/\1/p' /tmp/owner.body)
echo "key=$key"
echo "backup=$(sed -n 's/.*"backupCodes":\["\([A-Za-z0-9-]*\)".*/\1/p' /tmp/owner.body)"
echo "confirm=$(call owner /two-factor/verify-totp "{\"code\":\"$(totp "$key")\"}")"
echo "read-secret=$(call owner /two-factor/get-totp-uri '{"password":"__PASSWORD__"}')"
echo "password-step=$(signin phone)"
echo "redirect=$(grep -c '"twoFactorRedirect":true' /tmp/phone.body)"
echo "challenge-cookie=$(grep -c '__Secure-better-auth.two_factor' /tmp/phone)"
echo "before-code=$($CURL -b /tmp/phone -o /dev/null -w '%{http_code}' __ORIGIN__/api/v1/vehicles)"
echo "code=$(call phone /two-factor/verify-totp "{\"code\":\"$(totp "$key")\"}")"
echo "after-code=$($CURL -b /tmp/phone -o /dev/null -w '%{http_code}' __ORIGIN__/api/v1/vehicles)"
SCRIPT
)
two_factor_script=${two_factor_script//__ORIGIN__/$ORIGIN}
two_factor_script=${two_factor_script//__PASSWORD__/$password}
two_factor=$(client 10.240.12.105 "$two_factor_script")
tf() { sed -n "s/^$1=//p" <<<"$two_factor"; }
two_factor_key=$(tf key)
two_factor_backup=$(tf backup)
check "the member turns two-factor on (password step 200, setup 200, first code 200)" \
  test "$(tf signin) $(tf enable) $(tf confirm)" = "200 200 200"
check "the setup answer is not cached (Cache-Control: private, no-store)" grep -q 'no-store' <<<"$(tf cache)"
check "the secret can't be read again (404)" test "$(tf read-secret)" = 404
check "a password sign-in stops at the code step with a Secure challenge cookie" \
  test "$(tf password-step) $(tf redirect) $(tf challenge-cookie)" = "200 1 1"
check "the code step reaches no API (401), the code signs in (200), then the API answers (200)" \
  test "$(tf before-code) $(tf code) $(tf after-code)" = "401 200 200"
check "two_factors holds the member's encrypted secret, not the setup key" \
  test "$(sql "select count(*) from two_factors t join users u on u.id = t.user_id where u.email = 'smoke-2fa@example.invalid' and u.two_factor_enabled and t.verified and strpos(t.secret, '$two_factor_key') = 0")" = 1

section "Sign-in limits and withdrawn access"
person=$(sql "insert into users (name, email, email_verified, role, application_access_enabled) values ('Smoke person', 'smoke-access@example.invalid', true, 'member', true) returning id")
sql "insert into accounts (account_id, provider_id, user_id, password) values ('$person', 'credential', '$person', '$hash')" >/dev/null
sql "insert into invitations (email, token_hash, invited_by_user_id, expires_at, consumed_at, consumed_by_user_id) values ('smoke-access@example.invalid', '$(rand 32)', '$owner', now() + interval '1 day', now(), '$person')" >/dev/null
# Signs in from the given address; prints the status and leaves the cookies in /tmp/jar.
person_sign_in() {
  printf '%s' "\$CURL -c /tmp/jar -o /dev/null -w '%{http_code} ' -H 'content-type: application/json' -H 'origin: $ORIGIN' --data '{\"email\":\"smoke-access@example.invalid\",\"password\":\"$1\"}' $ORIGIN/api/auth/sign-in/email"
}
guessed=$(client 10.240.12.106 "for i in 1 2 3 4 5; do $(person_sign_in wrong-password-0); done; $(person_sign_in "$password")")
check "five wrong passwords from one address, then even the right one waits (got: $guessed)" \
  test "$guessed" = "401 401 401 401 401 429 "
person_session=$(client 10.240.12.107 "$(person_sign_in "$password"); echo; sed -n 's/.*\t\(__Secure-better-auth.session_token\)\t\(.*\)$/\1=\2/p' /tmp/jar")
check "the same person signs in from another address meanwhile" test "$(head -n1 <<<"$person_session")" = "200 "
person_cookie=$(tail -n1 <<<"$person_session")
person_auth="-H 'cookie: $person_cookie' -H 'origin: $ORIGIN'"
person_api="\$CURL -o /dev/null -w '%{http_code}' $person_auth $ORIGIN/api/v1/vehicles"
check "and reaches the API (200)" test "$(client 10.240.12.107 "$person_api")" = 200

# A database error while the session token and a reset token are statement parameters.
reset_token=$(rand 16)
sql "alter table sessions rename to sessions_away; alter table verifications rename to verifications_away" >/dev/null
broken=$(client 10.240.12.107 "$person_api; echo; \$CURL -w ' %{http_code}' -H 'content-type: application/json' -H 'origin: $ORIGIN' --data '{\"newPassword\":\"$password\",\"token\":\"$reset_token\"}' $ORIGIN/api/auth/reset-password")
sql "alter table sessions_away rename to sessions; alter table verifications_away rename to verifications" >/dev/null
check "a database error answers 500 without details" \
  bash -c '[[ $0 == 500*500 ]] && ! grep -qi -e select -e "$1" -e relation <<<"$0"' "$broken" "$reset_token"
check "the session works again afterwards" test "$(client 10.240.12.107 "$person_api")" = 200
compose logs --no-color web >"$WORK/broken.log" 2>&1
check "the web logs the error as a code (42P01)" grep -q 'code=database:42P01' "$WORK/broken.log"
person_token=${person_cookie#*=}
check "without the session token, the reset token, the address or the statement" \
  bash -c '! grep -qi -e "${1%%.*}" -e "$2" -e smoke-access -e "failed query" -e "params:" "$0"' "$WORK/broken.log" "$person_token" "$reset_token"

person_vehicle=$(sql "insert into vehicles (owner_id, model) values ('$person', 'Smoke second car') returning id")
person_link=$(client 10.240.12.107 "\$CURL -f $person_auth -H 'content-type: application/json' --data '{\"name\":\"Smoke\",\"vehicleId\":\"$person_vehicle\",\"expiresInDays\":1,\"include\":{\"vin\":false,\"history\":true,\"maintenance\":false,\"modifications\":false,\"wheelsTires\":false,\"factory\":false,\"costs\":false,\"documents\":false,\"photoPlaces\":false},\"albumIds\":[]}' $ORIGIN/api/v1/guest-links" |
  sed -n 's|.*/share/\([A-Za-z0-9_-]\{20,\}\)".*|\1|p')
open_person_link="\$CURL -w ' %{http_code}' $ORIGIN/share/$person_link"
check "the person's guest link opens (303)" bash -c '[[ $0 == *" 303" ]]' "$(client 10.240.12.108 "$open_person_link")"
withdrawn=$(compose run --rm tools withdraw-access smoke-access@example.invalid 2>&1) && access_status=0 || access_status=$?
check "withdraw-access succeeds and prints counts only (exit $access_status)" \
  bash -c '[[ $0 == 0 ]] && grep -q "Signed out 1 session(s), revoked 1 guest link(s)" <<<"$1" && ! grep -q smoke-access <<<"$1"' "$access_status" "$withdrawn"
check "the person's session no longer works (401)" test "$(client 10.240.12.107 "$person_api")" = 401
check "nor does the right password (401)" test "$(client 10.240.12.109 "$(person_sign_in "$password")")" = "401 "
closed=$(client 10.240.12.108 "$open_person_link")
check "the guest link answers the neutral page (404)" \
  bash -c '[[ $0 == *" 404" ]] && grep -q "This link has expired" <<<"$0" && ! grep -q "Smoke second car" <<<"$0"' "$closed"
access_exit() { compose run --rm tools "$@" >/dev/null 2>&1 && echo 0 || echo $?; }
check "a second run changes nothing (exit 4), nor does an unknown address (exit 3)" \
  test "$(access_exit withdraw-access smoke-access@example.invalid) $(access_exit withdraw-access nobody@example.invalid)" = "4 3"
check "the last administrator keeps access (exit 5)" test "$(access_exit withdraw-access smoke-owner@example.invalid)" = 5
check "restore-access gives it back (exit 0)" test "$(access_exit restore-access smoke-access@example.invalid)" = 0
check "the same password signs in again, and the guest link stays closed" \
  bash -c '[[ $0 == "200 "*" 404" ]]' "$(client 10.240.12.110 "$(person_sign_in "$password"); $open_person_link")"
# The later sections count the users, vehicles and sessions of the first two people.
sql "delete from sessions where user_id = '$person'; delete from guest_links where owner_id = '$person'; delete from audit_records where owner_id = '$person'; delete from invitations where consumed_by_user_id = '$person'; delete from vehicles where owner_id = '$person'; delete from users where id = '$person'" >/dev/null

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
check "no log line contains the two-factor setup key or a backup code" \
  bash -c "! grep -q -e \"\$1\" -e \"\$2\" \"\$0\"" "$WORK/all.log" "$two_factor_key" "$two_factor_backup"
check "no log line contains the session cookie" bash -c "! grep -qF -e \"\$1\" -e \"\$2\" \"\$0\"" "$WORK/all.log" "${cookie#*=}" "$person_token"

section "Container limits"
for service in caddy web worker postgres backup; do
  limits=$(docker inspect --format '{{.HostConfig.Memory}} {{.HostConfig.SecurityOpt}}' "$(compose ps -q "$service")")
  check "$service has a memory limit and no-new-privileges (got: $limits)" \
    bash -c '[[ ${0%% *} -gt 0 && $0 == *no-new-privileges* ]]' "$limits"
done
caddy_rights=$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.CapAdd}}' "$(compose ps -q caddy)")
check "Caddy has a read-only file system and only NET_BIND_SERVICE (got: $caddy_rights)" \
  bash -c '[[ $0 =~ ^true\ \[ALL\]\ \[(CAP_)?NET_BIND_SERVICE\]$ ]]' "$caddy_rights"

section "Worker heartbeat"
seen=$(sql "select last_seen_at is not null and version = '$VERSION' from operations_status where component = 'worker'")
check "the worker recorded its heartbeat with version $VERSION" test "$seen" = t

section "Reminder emails"
check "the worker's reminder job is on" bash -c "! grep -q reminders_disabled \"\$0\"" "$WORK/all.log"
sql "insert into action_items (owner_id, vehicle_id, kind, title, status, priority, deadline_on, idempotency_key) values ('$owner', '$vehicle', 'task', 'Smoke reminder', 'open', 'medium', '2031-01-01', gen_random_uuid())" >/dev/null
# One pass in the real worker image and role, with the clock at 08:00 on a future day and the
# sender replaced by a counter: nothing leaves the stack (Resend also resolves to nowhere). The
# worker itself is stopped meanwhile: its own pass every minute locks each user for a moment, and
# a pass that meets such a lock skips the user.
compose stop worker >/dev/null
reminder_pass() {
  compose run --rm -T worker node --import tsx --input-type=module -e '
    import { ReminderRunRepository, createDatabase } from "@mboard/db";
    import { runReminderPass } from "./src/reminders.ts";
    const { db, pool } = createDatabase(process.env.DATABASE_WORKER_URL);
    const messages = [];
    const pass = await runReminderPass({
      repository: new ReminderRunRepository(db),
      deliver: async (message) => void messages.push(message),
      appBaseUrl: process.env.APP_BASE_URL,
      now: () => new Date("2031-01-01T06:00:00Z"),
      log: () => undefined
    });
    await pool.end();
    const text = messages[0]?.email.text ?? "";
    console.log(pass.sent, pass.failed, messages[0]?.to ?? "-", text.includes("Smoke reminder") && text.includes("/maintenance?item="));'
}
first=$(reminder_pass | tail -n 1)
check "a reminder pass writes the owner's one email (got: $first)" test "$first" = "1 0 smoke-owner@example.invalid true"
second=$(reminder_pass | tail -n 1)
check "a second pass on the same day sends nothing (got: $second)" test "$second" = "0 0 - false"
check "the day is recorded as sent, with one reminder" \
  test "$(sql "select d.status, count(r.id) from reminder_digests d join reminder_records r on r.digest_id = d.id where d.digest_on = '2031-01-01' group by d.status")" = "sent|1"
compose start worker >/dev/null
compose logs --no-color worker >"$WORK/worker.log" 2>&1
check "no worker log line has an address, the API key or a reminder's text" \
  bash -c "! grep -q -e 'example.invalid' -e 're_smoke' -e 'Smoke reminder' \"\$0\"" "$WORK/worker.log"

section "Data alarm"
# So far without HEALTHCHECKS_DATA_URL: the worker runs and checks, and pings nothing.
check "without its URL the worker starts and still checks (data_alarm_ok)" \
  grep -q '"event":"data_alarm_ok"' "$WORK/worker.log"
# A stand-in for Healthchecks inside the stack: HTTPS with its own certificate, which only the
# smoke worker trusts. It prints the method and path of each request.
docker run --rm -u 0 -v mboard_smoke_ping:/smoke-ping -w /smoke-ping --entrypoint bash "$TOOLS" -ec '
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=data-ping" \
    -addext "subjectAltName=DNS:data-ping" -keyout key.pem -out cert.pem 2>/dev/null
  cat key.pem cert.pem >both.pem
  chmod 644 cert.pem both.pem'
docker run -d --name "$PING" --network "$NETWORK" --network-alias data-ping \
  -v mboard_smoke_ping:/smoke-ping:ro --entrypoint node "$TOOLS" -e '
    const pem = require("node:fs").readFileSync("/smoke-ping/both.pem");
    require("node:https").createServer({ key: pem, cert: pem }, (request, response) => {
      console.log(request.method, request.url);
      response.end("OK");
    }).listen(8443);' >/dev/null
pinged() { docker logs "$PING" 2>&1; }
wait_ping() {
  for _ in $(seq 30); do if grep -qxF "$1" <<<"$(pinged)"; then return 0; fi; sleep 1; done
  return 1
}
echo "HEALTHCHECKS_DATA_URL=https://data-ping:8443/smoke-check" >>"$ENV_FILE"
compose up -d worker >/dev/null 2>&1
check "with its URL it reports success right after the start" wait_ping "GET /smoke-check"
check "and no failure" bash -c '! grep -q fail <<<"$0"' "$(pinged)"
# A live connection whose last data is two days old. Personal BMW mode is off in this stack and the
# rows hold no credentials, so nothing tries to reach BMW.
connection=$(sql "insert into bmw_connections (owner_id, provider_mode, status, live_enabled, status_changed_at, last_successful_sync_at) values ('$owner', 'personal', 'ready', true, now() - interval '9 days', now() - interval '2 days') returning id")
sql "insert into bmw_vehicle_links (owner_id, vehicle_id, provider_mode, connection_id, external_vin, container_id, enabled, verified_at) values ('$owner', '$vehicle', 'personal', '$connection', 'WBADUMMY000000001', 'smoke', true, now())" >/dev/null
compose restart worker >/dev/null 2>&1
check "a connection without data for two days is reported as a failure" wait_ping "GET /smoke-check/fail"
check "Administration's status holds the reason" \
  test "$(sql "select failure_code from operations_status where component = 'data_alarm'")" = bmw_no_data
compose logs --no-color worker >"$WORK/worker.log" 2>&1
check "the worker logs the reason as a fixed code" \
  grep -q '"event":"data_alarm_failing","errorCode":"bmw_no_data"' "$WORK/worker.log"
check "without the owner, the car, the VIN or the ping address" \
  bash -c '! grep -q -e "$1" -e "$2" -e "$3" -e WBADUMMY -e smoke-check "$0"' "$WORK/worker.log" "$owner" "$vehicle" "$connection"
check "the telemetry report prints counts only" \
  grep -q "^telemetry_samples: 0 rows" <<<"$(compose run --rm tools telemetry-report 2>/dev/null)"
sql "delete from bmw_vehicle_links; delete from bmw_connections" >/dev/null
sed -i '/^HEALTHCHECKS_DATA_URL=/d' "$ENV_FILE"
compose up -d --wait worker >/dev/null 2>&1
docker rm -f "$PING" >/dev/null

section "Backup and restore drill"
compose run --rm tools init-repository | tail -n 1
compose run --rm tools backup | tail -n 1
backup=$(sql "select last_success_at is not null, backup_bytes > 50000000 from operations_status where component = 'backup'")
check "the backup succeeded and recorded its size" test "$backup" = "t|t"
drill=$(compose run --rm tools restore-drill --cleanup 2>&1 || true)
check "the restore drill passes (counts, checksums, files)" grep -q "Restore drill PASSED" <<<"$drill"
check "the drill compared row counts and checksums" grep -q "Row counts and checksums match" <<<"$drill"
check "the drill found the stored files consistent" grep -q "Storage is consistent" <<<"$drill"
# Only the failed drills may touch the database between the two counts. The worker's reminder pass
# writes a row for every user without one for today, on the real clock (every minute from 08:00).
compose stop web worker backup >/dev/null
before=$(compose run --rm tools counts)
if compose run --rm -e RESTIC_PASSWORD=wrong-password tools restore-drill >"$WORK/wrong.txt" 2>&1; then
  problem "a wrong restic password fails the drill"
else pass "a wrong restic password fails the drill"; fi
if compose run --rm tools restore-drill --snapshot deadbeef >"$WORK/missing.txt" 2>&1; then
  problem "a missing snapshot fails the drill"
else pass "a missing snapshot fails the drill"; fi
check "the failed drills left no drill database" test "$(sql "select count(*) from pg_database where datname like 'mboard_drill_%'")" = 0
after=$(compose run --rm tools counts) || true
check "the failed drills changed nothing in the source" same_counts "$before" "$after"
compose up -d --wait >/dev/null

section "Backup scheduler"
# The real service, with the backup time moved to one of the next two minutes.
at=$(compose exec -T backup date -d "+65 seconds" +%H:%M)
sed -i '/^MBOARD_BACKUP_TIME=/d' "$ENV_FILE"
echo "MBOARD_BACKUP_TIME=$at" >>"$ENV_FILE"
compose up -d backup >/dev/null 2>&1
# Meanwhile: a scheduler whose time zone changes its clocks today, at a backup time that doesn't
# exist. Its rule is "forward by one hour at 03:00 today, back on another day".
today=$(date +%-j)
other=$((today > 180 ? today - 100 : today + 100))
leap=$(compose run -d --rm -e "TZ=XST-2XDT,J$today/3,J$other/4" -e MBOARD_BACKUP_TIME=03:10 tools backup-loop | tail -n 1)
# Its second "Next backup" line ends the round: on a Sunday the restic check comes before it.
for _ in $(seq 50); do
  if [[ $(compose logs --no-color backup | grep -c "Next backup: ") -ge 2 ]]; then break; fi
  sleep 3
done
compose logs --no-color backup >"$WORK/backup.log" 2>&1
check "the scheduler started at $at and made its backup" grep -q "Backup finished: snapshot" "$WORK/backup.log"
check "then it plans the next day's" \
  bash -c '[[ $(grep -c "Next backup: .* $1 " "$0") -ge 2 ]]' "$WORK/backup.log" "$at"
check "on a day when the clocks go forward the scheduler keeps running and plans a time that exists" \
  bash -c '[[ $(docker inspect --format "{{.State.Status}}" "$0") == running ]] && docker logs "$0" 2>&1 | grep -q "Next backup: .* 0[34]:10"' "$leap"
docker rm -f -v "$leap" >/dev/null
sed -i '/^MBOARD_BACKUP_TIME=/d' "$ENV_FILE"
compose up -d backup >/dev/null 2>&1

section "Off-server copy"
# The volume with the restic repository is mounted read-only, as a stand-in for the read-only key.
docker volume create mboard_smoke_offsite >/dev/null
docker run --rm -u 0 -v mboard_smoke_offsite:/copy --entrypoint chown "$TOOLS" 1000:1000 /copy
offsite() {
  docker run --rm --network "$NETWORK" -v mboard_smoke_ops_work:/source:ro -v mboard_smoke_offsite:/var/lib/mboard/offsite \
    -e MBOARD_OFFSITE_DIR=smoke -e MBOARD_DB_HOST=postgres -e MBOARD_DB_MIGRATOR_USER=mboard_migrator \
    -e MBOARD_DB_MIGRATOR_PASSWORD="$(sed -n 's/^MBOARD_DB_MIGRATOR_PASSWORD=//p' "$ENV_FILE")" \
    -e RESTIC_PASSWORD="$(sed -n 's/^RESTIC_PASSWORD=//p' "$ENV_FILE")" -e RESTIC_REPOSITORY="$1" "$TOOLS" "${@:2}"
}
copied=$(offsite /source/restic-smoke offsite-copy --first 2>&1 || true)
check "the copy works without write access to the source" grep -q "Offsite copy finished and checked" <<<"$copied"
drill=$(offsite /var/lib/mboard/offsite restore-drill --cleanup 2>&1 || true)
check "a restore drill from the copy passes" grep -q "Restore drill PASSED" <<<"$drill"
docker volume rm mboard_smoke_offsite >/dev/null

section "Lost phone: reset-two-factor"
# The restore drill above ran with the member's two-factor sign-in on.
reset_output=$(compose run --rm tools reset-two-factor smoke-2fa@example.invalid 2>&1) && reset_status=0 || reset_status=$?
check "reset-two-factor succeeds while the web and worker run (exit $reset_status)" test "$reset_status" = 0
check "it prints counts only (no address)" \
  bash -c 'grep -q "Two-factor sign-in is off for the account" <<<"$0" && ! grep -q "smoke-2fa" <<<"$0"' "$reset_output"
check "the member's two-factor sign-in is off and every session is gone" \
  test "$(sql "select (select count(*) from two_factors) || '/' || (select count(*) from users where two_factor_enabled) || '/' || (select count(*) from sessions s join users u on u.id = s.user_id where u.email = 'smoke-2fa@example.invalid')")" = "0/0/0"
compose run --rm tools reset-two-factor smoke-2fa@example.invalid >/dev/null 2>&1 && again=0 || again=$?
check "a second run changes nothing (exit 4)" test "$again" = 4
compose run --rm tools reset-two-factor nobody@example.invalid >/dev/null 2>&1 && unknown=0 || unknown=$?
check "an unknown address changes nothing (exit 3)" test "$unknown" = 3
after_reset=$(client 10.240.12.105 "\$CURL -c /tmp/j -b /tmp/j -o /tmp/body -w '%{http_code}' -H 'content-type: application/json' -H 'origin: $ORIGIN' --data '{\"email\":\"smoke-2fa@example.invalid\",\"password\":\"$password\"}' $ORIGIN/api/auth/sign-in/email; echo; grep -c twoFactorRedirect /tmp/body; \$CURL -b /tmp/j -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H 'origin: $ORIGIN' --data '{}' $ORIGIN/api/auth/sign-out" | tr '\n' ' ')
check "the same password signs in without a code afterwards (then signs out)" test "$after_reset" = "200 0 200"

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
# This is also a new server before its restore.
compose run --rm tools backup >"$WORK/empty.txt" 2>&1 && empty=0 || empty=$?
check "an empty database is not backed up (exit $empty, empty_database)" \
  bash -c '[[ $0 == 4 ]] && grep -q empty_database "$1"' "$empty" "$WORK/empty.txt"
compose run --rm --entrypoint bash tools -c 'find /var/lib/mboard/storage -mindepth 1 -delete'
transfer=$(compose run --rm tools initial-transfer 2>&1 || true)
check "the initial transfer fills the empty target" grep -q "Initial transfer finished" <<<"$transfer"
check "it removed the sessions after the restore" grep -q "Removed 1 session(s)" <<<"$transfer"
check "the transferred files are consistent" grep -q "Storage is consistent" <<<"$transfer"
check "the owner, the member, the vehicle and the three files arrived" \
  test "$(sql "select (select count(*) from users) || '/' || (select count(*) from vehicles) || '/' || (select count(*) from attachments)")" = "2/1/3"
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
check "before it asks, it shows the snapshot's time, size, tags, users and vehicles" bash -c '
  for line in "Taken .*(Europe/Tallinn)" "Size .* MB" "Tags .*daily" "Users *2$" "Vehicles *1$" "Version *$1$"; do
    grep -q "$line" "$0" || exit 1
  done' "$WORK/unconfirmed.txt" "$VERSION"
# A pg_dump that fails as on a full disk, first in the PATH; pg_restore and psql are real.
no_dump() {
  printf 'RESTORE mboard\n' | compose run --rm -T --entrypoint bash tools -c '
    mkdir /tmp/bin && printf "#!/bin/sh\necho no space left on device >&2\nexit 1\n" >/tmp/bin/pg_dump && chmod +x /tmp/bin/pg_dump
    PATH=/tmp/bin:$PATH exec /opt/mboard-ops/mboard-ops.sh disaster-restore '"$1" 2>&1
}
sql "update vehicles set model = 'Entered after the backup'" >/dev/null
if refused=$(no_dump ""); then problem "a failed safety dump stops the restore"; else
  check "a failed safety dump stops the restore before anything is dropped" \
    bash -c 'grep -q "NOT dropped and nothing was changed" <<<"$0" && ! grep -q "moved to\|was dumped to" <<<"$0"' "$refused"
fi
check "the database and the files are untouched" \
  bash -c '[[ $0 == "Entered after the backup" ]]' "$(sql "select model from vehicles")"
check "and still consistent" grep -q "Storage is consistent" <<<"$(compose run --rm tools storage-verify 2>&1)"
# Snapshots that must never become the default, made directly with restic: no account, newer version.
fake_snapshot() {
  compose run --rm --entrypoint bash tools -c '
    d=/var/lib/mboard/work/backup; mkdir -p $d && echo dump >$d/database.dump && echo "$1" >$d/report.json
    restic -q backup --host mboard --tag daily --json $d | sed -n "s/.*\"snapshot_id\":\"\([0-9a-f]\{8\}\).*/\1/p"; rm -rf $d' _ "$1" | tail -n 1
}
fake=$(fake_snapshot '{"latestMigration":null,"expectedMigration":"x","tables":{"users":0},"checksums":{}}')
printf 'RESTORE mboard\n' | compose run --rm -T tools disaster-restore >"$WORK/noaccount.txt" 2>&1 || true
check "a snapshot without accounts is never restored by default" grep -q "newest snapshot has no account" "$WORK/noaccount.txt"
compose run --rm --entrypoint restic tools -q forget "$fake" >/dev/null
fake=$(fake_snapshot '{"latestMigration":"9999_future","expectedMigration":"9999_future","tables":{"users":2},"checksums":{}}')
printf 'RESTORE mboard\n' | compose run --rm -T tools disaster-restore --snapshot "$fake" >"$WORK/newer.txt" 2>&1 || true
check "a snapshot of a newer version is refused" grep -q "comes from a newer MBoard version" "$WORK/newer.txt"
compose run --rm --entrypoint restic tools -q forget "$fake" >/dev/null
# Access withdrawn after the backup: the snapshot below holds a session, a remembered device and
# two-factor sign-in; all are taken away again before the restore.
sql "insert into sessions (id, expires_at, token, user_id) select gen_random_uuid(), now() + interval '9 days', 'smoke-stolen', id from users where email = 'smoke-owner@example.invalid'" >/dev/null
sql "insert into verifications (identifier, value, expires_at) values ('trust-device-smoke', 'x', now() + interval '9 days')" >/dev/null
sql "update users set two_factor_enabled = true where email = 'smoke-owner@example.invalid'" >/dev/null
compose run --rm tools backup | tail -n 1
sql "delete from sessions; delete from verifications" >/dev/null
sql "update vehicles set model = 'Entered after the backup'" >/dev/null
unreadable=$(no_dump --current-database-unreadable || true)
check "--current-database-unreadable goes on, and says that there is no copy" \
  bash -c 'grep -q "Going on without a copy" <<<"$0" && grep -q "Disaster restore finished" <<<"$0" && ! grep -q "was dumped to" <<<"$0"' "$unreadable"
sql "insert into sessions (id, expires_at, token, user_id) select gen_random_uuid(), now() + interval '9 days', 'smoke-new', id from users limit 1" >/dev/null
restored=$(printf 'RESTORE mboard\n' | compose run --rm -T tools disaster-restore 2>&1 || true)
check "with the confirmation it restores the latest daily snapshot" grep -q "Disaster restore finished" <<<"$restored"
check "it says where the current database was dumped to" grep -q "current database was dumped to" <<<"$restored"
check "everyone is signed out and no device is remembered, but two-factor sign-in stays on" \
  test "$(sql "select (select count(*) from sessions) || '/' || (select count(*) from verifications) || '/' || (select count(*) from users where two_factor_enabled)")" = "0/0/1"
check "it lists what to check after a restore" grep -q "Guest links revoked since then are open again" <<<"$restored"
check "the restored data and files are consistent" \
  bash -c 'grep -q "Storage is consistent" <<<"$0" && [[ $(grep -c "^  users *2$" <<<"$0") -ge 1 ]]' "$restored"
compose up -d --wait >/dev/null
health=$(client 10.240.12.101 '$CURL -f '"$ORIGIN"'/api/health')
check "the site is healthy again" test "$health" = '{"status":"ok"}'

section "Result"
if ((failures > 0)); then
  echo "$failures check(s) failed."
  exit 1
fi
echo "All checks passed in $(($(date +%s) - started))s."
