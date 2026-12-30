# ADR-011: Milestone 2 identity, persistence, and tenant boundary

Status: Accepted for implementation review  
Date: 2026-11-26  
Scope: Milestone 2 only

## Context

MBoard needs invite-only durable identity and manual vehicle data before any BMW integration. The highest risk is cross-tenant access: ordinary members and operational administrators must be unable to read or mutate another owner's vehicle data even through guessed identifiers or direct API calls. Local development and CI also need reproducible PostgreSQL, email verification/reset without an external service, and destructive-test separation from development data.

## Decision

- Pin the supported PostgreSQL `18.7-bookworm` official image and bind it only to `127.0.0.1:54329`. Keep a named persistent development volume. Initialize separate `mboard_dev` and `mboard_test` databases and distinct non-owner runtime roles; migration credentials remain separate.
- Pin Better Auth 1.7.27, Drizzle ORM 0.45.4, Drizzle Kit 0.31.11, node-postgres 8.23.1, Zod 4.6.7, and dotenv 18.0.10. Better Auth 1.7.28 was less than one day old when resolved and was excluded by the existing package-age policy. Use the official Drizzle adapter with `transaction: true`, database-generated UUIDs, database sessions, verified email, and built-in password hashing.
- Keep Better Auth's supported signup endpoint but reject it with a before hook unless the request carries a server-only internal credential. The public MBoard registration route validates and rate-limits input, atomically reserves the hashed invitation, calls Better Auth server-side, consumes once, and releases on failure. A five-minute lease makes process interruption retryable without enabling replay.
- Store application role on the Better Auth user as a server-owned additional field (`input: false`) and create a separate locale/timezone profile row with a database trigger. The first administrator is created only by a local command that accepts no password argument and refuses if an administrator already exists.
- Use local database email capture only in development/test. Captured action URLs are never logged and are shown only by a loopback-only development page. Production environment validation requires HTTPS, external mode, and provider credentials; because no production adapter is approved in this milestone, delivery fails closed.
- Treat the authenticated user as the tenant. Every garage/odometer service obtains the user ID from the server session. Repositories apply explicit owner predicates, composite tenant-safe foreign keys, and a transaction-local `mboard.owner_id` setting. Forced PostgreSQL RLS on vehicles, selected preferences, and odometer readings independently denies access without the correct setting. RLS applies to the non-owner runtime roles; administrators use the same owner context and receive no content bypass.
- Append manual odometer readings. Chronological conflicts are stored as `needs_review` and excluded from the latest applicable reading until the owner corrects the wrong one (M12h, ADR-032); nothing is silently overwritten.
- Do not create BMW, telemetry, maintenance, expenses, file, sharing, or notification tables prematurely. The fictional fixture remains isolated in `packages/integrations`/optional seed and has no login credentials.

## Consequences

- A compromised application runtime connection still needs a transaction-local tenant context to access RLS-protected vehicle data. The migration owner remains privileged and must never be used by the web runtime.
- Auth tables are not RLS protected because Better Auth must resolve sessions across users; access to them is confined to server code and the runtime role. Invitation administration is enforced in the service/API layer and audited.
- Registration is not a single PostgreSQL transaction across the invitation repository and Better Auth API. The reservation prevents concurrency; if final consumption unexpectedly fails after user creation, the route deletes only the newly created unverified account and reports a retryable conflict. Abrupt process death can leave an unverified account or lease requiring operator reconciliation; this is a known limitation to harden before deployment.
- The integration reset command drops schemas only after validating `APP_ENV=test` and a database name ending `_test`. Development volume/data is never reset by test commands.
- Production remains intentionally unavailable until external email, HTTPS, backup/restore, and deployment hardening are implemented and reviewed.
