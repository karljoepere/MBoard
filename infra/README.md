# infra

Production and operations files (Milestones 12a and 12e, ADR-026 and ADR-029). The runbook is `docs/DEPLOYMENT.md`.

- `caddy/` — the Caddyfile and its `www`/HSTS snippets (reverse proxy, automatic HTTPS, no access log).
- `postgres/init-databases.sh` — the development cluster (`compose.yaml`); `init-production.sh` — the production cluster (`compose.production.yaml`).
- `ops/mboard-ops.sh` — the tools image's entry point: migrate, backup, backup-loop, check, snapshots, snapshot-info, restore-drill, off-server copy, initial transfer (export and import), disaster restore, storage verification.
- `smoke/` — CI job "Production stack": `production-smoke.sh` (the whole stack), `rollback-smoke.sh` (deploy and rollback against the previous release's images), `ops-tests.sh` (the operations script's rules) and the compose override.
- `drill/compose.yaml` — restore drills and the off-server copy on the owner's PC, in their own compose project and volume.
- `production.env.example` — every production setting with placeholders; the real file is generated on the server.
