# ADR-013 — BMW CarData provider, worker, and credential boundaries

Date: 2026-11-27
Status: accepted and merged through Milestone 3 / PR #3

## Context

MBoard needs deterministic development/CI behavior and an owner-only path to BMW Personal CarData without weakening tenant isolation or treating an experimental personal authorization as permission for hosted friends. CarData combines short-lived OAuth credentials, a daily-limited REST API, one MQTT stream per account, duplicates/out-of-order measurements, and provider data that must not become trusted domain state without validation.

## Decision

- Use one typed provider boundary with deterministic mock and personal REST/MQTT adapters. Mock is the default. Personal mode is local-development-only, explicitly enabled, and exact-owner-email gated; administrator role is irrelevant.
- Keep provider I/O in a separate long-lived Node worker. The web process starts authorization and queues owner-scoped work. PostgreSQL sync claims, token-version compare-and-swap, and expiring generation leases coordinate multiple workers without Redis.
- Store credential fields only as versioned AES-256-GCM envelopes with random nonces and owner/connection/credential-kind AAD. Encryption keys remain outside the database and browser. Create worker roles as NOLOGIN and enable a password only through explicit provisioning.
- Accept only seven reviewed descriptors. Normalize units/types, preserve provenance and timestamps, quarantine invalid/conflicting data, maintain a monotonic latest projection, and create separate BMW-provenance odometer readings. Store only a bounded sanitized allowlisted envelope for 30 days and sync history for 90 days; never retain GPS or arbitrary payloads.
- Require the user to confirm an exact PRIMARY VIN mapping. Reuse compatible containers and require explicit consent to create one. Coalesce/rate-limit manual snapshots, cap transient retries, honor `Retry-After`, and pace MQTT reconnects at 65 seconds or longer.
- Disconnect locally clears credentials and stops future work but preserves normalized history. Do not claim remote revocation because no verified personal revocation endpoint is documented.

Clarification (2026-11-28, Milestone 4 documentation review): "provider I/O in the worker" applies to snapshots, streaming, refresh and ingestion. Device authorization start, token polling, PRIMARY mapping and container inspection/creation are performed server-side by the owner-scoped web routes; the browser never calls BMW. The decision itself is unchanged.

## Consequences

The app and worker have more explicit operational setup, including a separate database credential and encryption-key backup. On 2026-11-28 the owner accepted one controlled local authorization, container reuse, REST/MQTT ingestion, automatic refresh/resubscription, graceful shutdown, and local disconnect within the limitations recorded in `docs/BMW_INTEGRATION.md`. This does not establish production readiness, remote revocation, or hosted multi-user acceptance. Hosted friend authorization remains a separate legal/provider decision and is not enabled by this architecture.

## Alternatives rejected

- Browser-side BMW calls or token storage: exposes secrets and bypasses worker coordination.
- One database superuser for web and worker: defeats least privilege and makes global work claiming unsafe.
- Persisting complete provider payloads: violates minimization and risks GPS/unknown private data.
- Redis or a new microservice: unnecessary for the current 5–10-user architecture; PostgreSQL locking/CAS/leases are sufficient.
