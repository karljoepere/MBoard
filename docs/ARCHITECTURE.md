# Architecture — initial decisions

Modular monolith, pnpm workspace, Next.js web and long-running Node worker, shared TypeScript domain and DB packages. PostgreSQL with Drizzle migrations; Better Auth on server (confirm current adapter and session/MFA features at bootstrap), Zod validation, MQTT.js, Sharp, Resend adapter, Tailwind/shadcn, Recharts, Lucide, optional Motion, Vitest/Playwright. Node active LTS, pin resolved package versions and lockfile, CI on Linux. No Next.js serverless-only hosting dependency. Docker Compose with Caddy, web, worker, postgres; persistent DB and files volumes; build images in CI when useful. Local development on Windows via Node/pnpm and Docker Desktop/WSL2 for DB if available. No assumption Docker installed.

```
apps/web/            Next.js App Router, auth, versioned API, UI
apps/worker/         BMW sessions, ingestion, scheduler, outbox sender
packages/domain/     pure use cases, rules, contracts, DTOs
packages/db/         schema, migrations, scoped repositories
packages/integrations/ BMW mock/personal, storage, email, fuel prices, video metadata
infra/               Dockerfiles, Compose, Caddy, backup scripts (later)
```

HTTP API `/api/v1`: vehicles, snapshots, maintenance schedules/services, events, expenses, tire sets/switches, refuels/candidates, modifications, tracks, factory, media, settings, guest links. Design resource routes only when feature implemented; OpenAPI or equivalent documented DTOs. Browser same-origin authenticated session, CSRF protection; future native app separate auth design, not browser cookie imitation. Server-side pagination, filters, stable ordering. Never trust client vehicle membership. Services accept scoped authenticated principal; worker has explicit connection/vehicle scope. UI uses server data, no direct DB/browser tokens. All writes transactional and idempotent where retryable. Domain not coupled to Next.js. Provider interfaces: BMW authorize/refresh/listVehicles/getSnapshot/subscribe/disconnect; storage put/get/delete/sign (local private paths then S3); email send; price fetch; media metadata. Use fake provider by default. Web does not open MQTT sessions; worker maintains one per BMW account (multiple VIN topics where verified), DB lease/advisory locks with fencing and graceful handoff. Scheduler claims jobs with transactional locks and backoff. Outbox for notifications, retries with durable state and provider idempotency where supported; no promise of exactly-once external delivery. Request and job timeouts. Health endpoints distinguish process, DB and provider state; metrics for lag, retries, disk, outbox, token expiry; structured redacted logs. No per-user worker service initially.

## Scaling
Start on EU VPS 4GB min, prefer 8GB; web/worker/DB/files same host, no HA claim. Scale vertically on CPU/RAM/disk/latency; object storage then managed Postgres and split worker/web; API compatibility preserved. Use S3-compatible private bucket later, no hardcoded disk URLs. Introduce queue/cache only when evidence warrants. Keep tenant columns indexed and bounded queries, telemetry retention policy. PWA manifest/icons, HTTPS, offline shell only; do not cache authenticated data or guest tokens in service worker; native Expo/React Native future. Shared backend and domain types not automatic UI reuse.

## Decision log
ADR-001 modular monolith + worker; ADR-002 Postgres canonical events/expenses; ADR-003 self-host auth library rather than writing auth; ADR-004 local private storage adapter and quotas; ADR-005 BMW personal provider gated, third-party adapter future; ADR-006 dark responsive PWA first. These are proposed technical decisions based on current constraints; revisit with user if blockers. No deployment purchased.

ADR-007 Admin-assisted BMW onboarding only after terms gate; isolated user consent and credential storage. No self-service onboarding wizard for friends initially. Admin operational role is separate from owner permission; it never broadens data access by default. ADR-008 GitHub private, local-first implementation, no hosting before validated local milestones. ADR-009 Internal versioned API prepares for native clients, PWA first; no public consumer API or native app in current scope.
