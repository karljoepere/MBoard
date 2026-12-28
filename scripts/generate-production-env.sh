#!/usr/bin/env bash
# Writes /opt/mboard/.env.production (mode 0600) on the production server: fresh random secrets
# plus the values only the owner has, asked for here. Milestone 12a; runbook: docs/DEPLOYMENT.md.
#
#   scripts/generate-production-env.sh
#
# It refuses to overwrite an existing file. It prints no secret except the restic password, once,
# so the owner can put it in the password manager: without it the backups cannot be read.
# Nothing it writes is ever committed (.env.* is ignored by Git).
set -Eeuo pipefail
umask 077

readonly TARGET=${1:-.env.production}

if [[ -e $TARGET ]]; then
  echo "$TARGET already exists; nothing was changed. Remove it yourself only if you really mean to." >&2
  exit 1
fi
command -v openssl >/dev/null || { echo "openssl is required." >&2; exit 1; }

hex() { openssl rand -hex 32; }
base64_key() { openssl rand -base64 32 | tr -d '\n'; }
secret() { openssl rand -base64 48 | tr -d '\n=' | tr '+/' '-_'; }

ask() {
  local prompt=$1 default=${2:-} value
  if [[ -n $default ]]; then read -r -p "$prompt [$default]: " value; else read -r -p "$prompt: " value; fi
  value=${value:-$default}
  [[ $value != *$'\n'* && $value != *'"'* && $value != *"'"* && $value != *'$'* && $value != *' '* ]] ||
    { echo "Quotes, spaces and \$ are not accepted here." >&2; exit 1; }
  printf '%s' "$value"
}

ask_secret() {
  local prompt=$1 value
  read -r -s -p "$prompt (input hidden): " value
  echo >&2
  [[ -n $value && $value != *'"'* && $value != *"'"* && $value != *'$'* && $value != *' '* ]] ||
    { echo "A value is required; quotes, spaces and \$ are not accepted." >&2; exit 1; }
  printf '%s' "$value"
}

ask_https_url() {
  local value
  value=$(ask "$1 (leave empty to skip)")
  [[ -z $value || $value =~ ^https://[A-Za-z0-9./_-]+$ ]] || { echo "Must be an https:// URL." >&2; exit 1; }
  printf '%s' "$value"
}

echo "MBoard production settings. Values you type are written to $TARGET only."
domain=$(ask "Domain" "mboard.ee")
[[ $domain =~ ^[a-z0-9.-]+$ ]] || { echo "Invalid domain." >&2; exit 1; }
www_redirect=$(ask "Also redirect www.$domain to $domain? Its DNS record must exist first (on/off)" "on")
[[ $www_redirect == on || $www_redirect == off ]] || { echo "Answer on or off." >&2; exit 1; }
owner_email=$(ask "Owner email (the only account that may connect BMW)")
[[ $owner_email =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || { echo "Invalid email." >&2; exit 1; }
resend_key=$(ask_secret "Resend API key")
b2_bucket=$(ask "Backblaze B2 bucket name")
b2_endpoint=$(ask "Backblaze B2 S3 endpoint" "s3.eu-central-003.backblazeb2.com")
[[ $b2_bucket =~ ^[A-Za-z0-9-]+$ && $b2_endpoint =~ ^s3\.[a-z0-9-]+\.backblazeb2\.com$ ]] ||
  { echo "Invalid bucket or endpoint." >&2; exit 1; }
b2_key_id=$(ask "Backblaze B2 application key ID")
b2_key=$(ask_secret "Backblaze B2 application key")
healthchecks_backup=$(ask_https_url "Healthchecks.io ping URL of the backup check")
healthchecks_worker=$(ask_https_url "Healthchecks.io ping URL of the worker check")
healthchecks_data=$(ask_https_url "Healthchecks.io ping URL of the data check (mboard-data)")
bmw_client_id=$(ask "BMW CarData client ID (leave empty to add later)")
bmw_streaming_username=$(ask "BMW CarData streaming username (leave empty to add later)")

restic_password=$(secret)

cat >"$TARGET" <<EOF
# MBoard production settings, generated $(date -u +%Y-%m-%dT%H:%M:%SZ) by scripts/generate-production-env.sh.
# Never commit or share this file. Keep a copy in the password manager (runbook, "What to keep").

MBOARD_DOMAIN=$domain
# on = also redirect www.$domain (create its DNS record first)
MBOARD_WWW_REDIRECT=$www_redirect
# on = send HSTS (only after HTTPS works for the domain; runbook step "Turn on HSTS")
MBOARD_HSTS=off
EMAIL_FROM=MBoard <no-reply@$domain>
RESEND_API_KEY=$resend_key

MBOARD_DB_MIGRATOR_PASSWORD=$(hex)
MBOARD_DB_RUNTIME_PASSWORD=$(hex)
MBOARD_DB_WORKER_PASSWORD=$(hex)
BETTER_AUTH_SECRET=$(secret)
MBOARD_INTERNAL_AUTH_SECRET=$(secret)

RESTIC_REPOSITORY=s3:https://$b2_endpoint/$b2_bucket/mboard
RESTIC_PASSWORD=$restic_password
B2_KEY_ID=$b2_key_id
B2_APPLICATION_KEY=$b2_key
HEALTHCHECKS_BACKUP_URL=$healthchecks_backup
HEALTHCHECKS_WORKER_URL=$healthchecks_worker
HEALTHCHECKS_DATA_URL=$healthchecks_data
MBOARD_BACKUP_TIME=02:10

# Personal BMW mode (ADR-026): off until the owner reconnects BMW from Settings in production.
# To turn it on: BMW_PROVIDER=personal and BMW_PERSONAL_ENABLED=true, then scripts/mboard-compose.sh up -d
BMW_PROVIDER=mock
BMW_PERSONAL_ENABLED=false
BMW_ALLOWED_OWNER_EMAIL=$owner_email
BMW_PERSONAL_CLIENT_ID=$bmw_client_id
BMW_STREAMING_USERNAME=$bmw_streaming_username
# The production keyring is new: the development keyring stays on the owner's PC and is never copied.
BMW_ENCRYPTION_ACTIVE_VERSION=1
BMW_ENCRYPTION_KEYS=1:$(base64_key)
EOF
chmod 600 "$TARGET"

cat <<EOF

Wrote $TARGET (mode 0600).

Store this restic password in your password manager NOW. Without it the backups cannot be
read by anyone, including you:

    $restic_password

Then also store a copy of the whole $TARGET in the password manager (it holds the BMW keyring;
losing the keyring only means reconnecting BMW, losing the restic password means losing the
backups). This password is not shown again.
EOF
