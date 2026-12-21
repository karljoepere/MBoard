# Architecture — initial decisions

Modular monolith, pnpm workspace, Next.js web and long-running Node worker, shared TypeScript domain and DB packages. PostgreSQL with Drizzle migrations; Better Auth on server (confirm current adapter and session/MFA features at bootstrap), Zod validation, MQTT.js, Sharp, Resend adapter, Tailwind/shadcn, Recharts, Lucide, optional Motion, Vitest/Playwright. Node active LTS, pin resolved package versions and lockfile, CI on Linux. No Next.js serverless-only hosting dependency. Docker Compose with Caddy, web, worker, postgres; persistent DB and files volumes; build images in CI when useful. Local development on Windows via Node/pnpm and Docker Desktop/WSL2 for DB if available. No assumption Docker installed.

```
apps/web/            Next.js App Router, auth, versioned API, UI
apps/worker/         BMW sessions, ingestion, scheduler, outbox sender
packages/domain/     pure use cases, rules, contracts, DTOs
packages/db/         schema, migrations, scoped repositories
packages/integrations/ BMW mock/personal, storage, email, video metadata (the fuel price integration was dropped in M7, ADR-019)
infra/               Dockerfiles, Compose, Caddy, backup scripts (later)
```

HTTP API `/api/v1`: vehicles, snapshots, maintenance schedules/services, events, expenses, tire sets/switches, refuels and fuel stations (M7; candidates deferred), modifications, tracks, factory, media, settings, guest links. Design resource routes only when feature implemented; OpenAPI or equivalent documented DTOs. Browser same-origin authenticated session, CSRF protection; future native app separate auth design, not browser cookie imitation. Server-side pagination, filters, stable ordering. Never trust client vehicle membership. Services accept scoped authenticated principal; worker has explicit connection/vehicle scope. UI uses server data, no direct DB/browser tokens. All writes transactional and idempotent where retryable. Domain not coupled to Next.js. Provider interfaces: BMW authorize/refresh/listVehicles/getSnapshot/subscribe/disconnect; storage put/get/delete/sign (local private paths then S3); email send; media metadata (no fuel price fetch since M7). Use fake provider by default. Web does not open MQTT sessions; worker maintains one per BMW account (multiple VIN topics where verified), DB lease/advisory locks with fencing and graceful handoff. Scheduler claims jobs with transactional locks and backoff. Outbox for notifications, retries with durable state and provider idempotency where supported; no promise of exactly-once external delivery. Request and job timeouts. Health endpoints distinguish process, DB and provider state; metrics for lag, retries, disk, outbox, token expiry; structured redacted logs. No per-user worker service initially.

## Scaling
Start on EU VPS 4GB min, prefer 8GB; web/worker/DB/files same host, no HA claim. Scale vertically on CPU/RAM/disk/latency; object storage then managed Postgres and split worker/web; API compatibility preserved. Use S3-compatible private bucket later, no hardcoded disk URLs. Introduce queue/cache only when evidence warrants. Keep tenant columns indexed and bounded queries, telemetry retention policy. PWA manifest/icons, HTTPS, offline shell only; do not cache authenticated data or guest tokens in service worker; native Expo/React Native future. Shared backend and domain types not automatic UI reuse.

## Decision log
ADR-001 modular monolith + worker; ADR-002 Postgres canonical events/expenses; ADR-003 self-host auth library rather than writing auth; ADR-004 local private storage adapter and quotas; ADR-005 BMW personal provider gated, third-party adapter future; ADR-006 dark responsive PWA first. These are proposed technical decisions based on current constraints; revisit with user if blockers. No deployment purchased.

ADR-007 Admin-assisted BMW onboarding only after terms gate; isolated user consent and credential storage. No self-service onboarding wizard for friends initially. Admin operational role is separate from owner permission; it never broadens data access by default. ADR-008 GitHub private, local-first implementation, no hosting before validated local milestones. ADR-009 Internal versioned API prepares for native clients, PWA first; no public consumer API or native app in current scope.

## Milestone 2 historical boundary

The web runtime uses Better Auth's transactional Drizzle adapter and the non-owner PostgreSQL runtime role. Authentication routes live under `/api/auth`; MBoard domain routes are versioned under `/api/v1` and resolve the principal server-side. `packages/db` owns schema, migrations, and scoped repositories; UI modules do not query PostgreSQL directly. `apps/worker` now depends on the same domain/database boundary but remains functionally disabled and makes no BMW requests.

PostgreSQL defense in depth combines owner predicates, composite ownership foreign keys, and forced RLS for `vehicles`, `selected_vehicle_preferences`, and `odometer_readings`. Repositories set `mboard.owner_id` only with `set_config(..., true)` inside the current transaction, preventing pool leakage. Auth tables remain outside RLS so Better Auth can resolve sessions; the web never exposes raw DB/auth access to the browser. See ADR-011 and `docs/API.md`.

ADR-012 adds an application-admission gate beside Better Auth identity: password/session mechanisms stay library-owned, while invitation consumption or first-admin promotion atomically enables private application access. Development and test web processes bind to distinct loopback ports, custom mutations enforce configured Origin, and forwarded client IP headers remain disabled until a reviewed proxy topology exists.

## Milestone 3 current boundary

The worker is now functional for deterministic mock ingestion and an explicitly enabled, owner-only local personal BMW adapter. Provider I/O remains outside the browser: authorization, polling, mapping and container calls run in server-side web routes, while snapshots, streaming, refresh and ingestion run in the worker. `packages/integrations` owns strict REST/MQTT adapters, the descriptor registry, normalization, and credential encryption; `packages/db` owns durable REST budgets, authorization/container claims, sync jobs, leases, token generations, tenant fences, and telemetry persistence. Settings initiates authorization/link/sync/disconnect through owner-scoped `/api/v1` routes; Overview reads only normalized server data.

Mock and personal data are partitioned. Only seven verified descriptors may be requested live. Personal credentials use versioned AES-256-GCM envelopes; worker operations use the dedicated least-privilege role and database-clock fencing. Local disconnect clears credentials and future work while retaining history, but does not claim remote BMW revocation. The owner accepted one controlled local authorization, REST/MQTT drive, automatic refresh/resubscription, shutdown, and disconnect; production and hosted friends remain prohibited. See ADR-013, `docs/BMW_INTEGRATION.md`, and `docs/HANDOFF.md`.

## Milestone 4 Overview boundary

`packages/domain` owns `OverviewService`, the `OverviewReadPort`, the field-to-descriptor contract and pure derivations (per-field states, fuel percentage, connection health). `packages/db` implements the port with `OverviewReadRepository`, reading the vehicle's retained link and one provider-mode telemetry partition in a single owner-scoped RLS transaction and evaluating stream leases with PostgreSQL `now()`. The Overview page renders only the resulting view model and imports neither repositories nor `@mboard/integrations`. See ADR-014.

## Milestone 12a production topology (ADR-026)

One netcup VPS 500 G12.5 (planned as an OVHcloud VPS-1, which was sold out; ADR-026 amendment) runs `compose.production.yaml`: Caddy (TLS, the only published service) → web (Next.js standalone) on a fixed internal subnet; the worker (heartbeat every 60 s, BMW in mock mode until the owner reconnects) and the backup service (daily restic snapshot of a `pg_dump` and the storage volume) beside it; PostgreSQL 18.7 with the `mboard` database. Images (`mboard-web`, `mboard-worker`, `mboard-tools`) are built by GitHub Actions for a `v*` tag and pulled by the server; `scripts/deploy.sh <tag>` pulls a version, backs up with the live one, then switches, migrates and starts. The tools image holds the operations commands (`mboard-ops`: migrate, backup, restore drill, initial transfer, disaster restore, storage verification, and since M12b `reset-two-factor`); their TypeScript side is `apps/worker/src/ops/cli.ts` on top of `packages/db` (`operations-repository.ts`, `storage-verification.ts`). The development stack (`compose.yaml`, `mboard_dev`) is unchanged and frozen for real data after the transfer.

Two-factor sign-in (M12b, ADR-027) is Better Auth's `twoFactor` plugin inside the web's existing auth handler: no new service, table access for the web role only, and the gaps the plugin leaves closed in `apps/web/lib/auth.ts` (database hooks and request hooks). The recovery path runs in the tools image against the database, without the web.
