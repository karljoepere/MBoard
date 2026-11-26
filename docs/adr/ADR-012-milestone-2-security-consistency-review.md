# ADR-012: Milestone 2 security and consistency review

Status: Accepted for final Milestone 2 review  
Date: 2026-11-26  
Scope: Limited Milestone 2 review fixes

## Context

The accepted Milestone 2 foundation needed stronger boundaries around local secret capture, invitation admission, concurrent vehicle selection, odometer replay/conflicts, destructive tests, and same-origin mutations. Better Auth user creation and invitation consumption cannot share one ORM transaction because the supported auth API owns its transaction.

## Decision

- Treat application admission as a separate, denied-by-default user state. Better Auth continues to own passwords, verification, and sessions. The application resolves a principal only for admitted users, and email sign-in is rejected before password processing for unadmitted users.
- Reserve the invitation before user creation. Final consumption locks and revalidates the invitation, verifies the user email, consumes the invitation, and enables application access in one PostgreSQL transaction. Normal failure cleanup is best effort; safety does not depend on deletion. A later valid reservation may delete only an unadmitted row for the same email and retry. Existing pre-migration users are backfilled as admitted to preserve reviewed accounts.
- Use the same denied-by-default state for first-administrator signup. A table lock makes the existence check and role/admission update atomic. Concurrent losers and interrupted signups remain unadmitted.
- Bind development to `127.0.0.1:3000` and E2E to a newly started `127.0.0.1:3100` process. Capture mode requires loopback URLs; production rejects capture. Secret-bearing responses use no-store/no-referrer/noindex headers. The Host check is defense in depth, not the network boundary.
- Require exact configured Origin on custom `/api/v1` mutations. Do not use client-supplied IP headers. Forwarded IP trust remains disabled unless future deployment supplies reviewed proxy CIDRs and network-level origin restriction.
- Serialize create/select/archive per owner with a transaction advisory lock. Archive changes selection only when the selected row was archived; concurrent archive/select operations cannot leave an archived preference.
- Allow five minutes of future clock skew for manual odometer readings. Exact `(owner, vehicle, provenance, measured_at, km)` replay is idempotent. The first accepted value at an identical timestamp wins; later conflicting values and chronology conflicts remain append-only as `needs_review` and never become latest applicable.
- Reset only the exact loopback `mboard_test` database after checking environment, URLs, roles, and connected identity. Playwright never reuses an existing server. New environment generation creates distinct development/test secrets; existing files are never overwritten, while test runtime derives purpose-separated effective secrets for legacy local files.
- Replace runtime `ALL TABLES` DML with explicit grants in migration `0002`. RLS remains limited to vehicle content tables; auth and invitation metadata still rely on server-only access and authorization.

## Consequences and limitations

- A crash after Better Auth signup may leave an unadmitted user and a captured/sent verification link. The link may verify identity but cannot grant application access or a private principal. Retry requires the invitation reservation lease to expire or be released.
- Backfilling pre-migration users preserves compatibility but necessarily treats all already existing local accounts as previously accepted. The migration does not attempt to infer historical orphan status.
- Email-keyed limits prevent spoofed IP bypass but can let an attacker temporarily rate-limit a known email. Responses remain generic. Proxy-aware per-client limiting is deferred until deployment topology exists.
- The five-minute future allowance is an explicit clock-skew tolerance, not permission to enter planned readings. Odometer correction/supersession UI remains deferred.
- Production is still disabled: external email delivery, HTTPS/proxy deployment, backups, and restore verification remain required before exposure.

