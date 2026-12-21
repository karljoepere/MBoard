# infra

Production and operations files (Milestone 12a, ADR-026). The runbook is `docs/DEPLOYMENT.md`.

- `caddy/` — the Caddyfile and its `www`/HSTS snippets (reverse proxy, automatic HTTPS, no access log).
- `postgres/init-databases.sh` — the development cluster (`compose.yaml`); `init-production.sh` — the production cluster (`compose.production.yaml`).
- `ops/mboard-ops.sh` — the tools image's entry point: migrate, backup, backup-loop, check, snapshots, restore-drill, initial transfer (export and import), disaster restore, storage verification.
- `smoke/` — the production stack smoke test (CI job "Production stack") and its compose override.
- `drill/compose.yaml` — restore drills on the owner's PC in their own compose project and volume.
- `production.env.example` — every production setting with placeholders; the real file is generated on the server.
