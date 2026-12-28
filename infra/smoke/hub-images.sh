#!/usr/bin/env bash
# Prints a compose override that pulls a production compose file's Docker Hub images through a
# mirror (MBOARD_SMOKE_HUB, for example mirror.gcr.io), with the same tags and digests. The smoke
# tests use it when Docker Hub rate-limits anonymous pulls. The pins themselves are written only in
# compose.production.yaml, where Dependabot updates them.
#
#   infra/smoke/hub-images.sh compose.production.yaml mirror.gcr.io
set -Eeuo pipefail

awk -v hub="$2" '
  { sub(/\r$/, "") }
  /^services:/ { print; services = 1; next }
  /^[^ #]/ { services = 0 }
  services && /^  [a-z0-9_-]+:$/ { service = $0 }
  services && /^    image: [a-z0-9]+:[^\/]+@sha256:[0-9a-f]+$/ {
    print service
    print "    image: " hub "/library/" $2
  }
' "$1"
