# Testing & acceptance

Vitest domain tests, PostgreSQL integration tests (real migrations and constraints), Playwright desktop/mobile tests, mock BMW adapter; no live network calls in CI. CI lint/typecheck/unit/integration/build and selected E2E; pin toolchain and lockfile. Test responsive widths 375, 390, 768, 1440, keyboard and reduced motion. Check empty/loading/error/stale/partial states, no fake data, date timezone DST, numeric formatting. Snapshot visual review against 11 mockups, not pixel-perfect if usability improves.

| Area | Acceptance tests |
|---|---|
| Auth | invite expiry/single use, verified email, session persists, revoke, reset, no public registration |
| Isolation | owner A cannot read/write/delete B vehicle, event, expense, assets, exports or job by guessed ID; guest cannot mutate or access unshared fields; admin metadata only |
| BMW | device pending/slow_down/expiry, refresh rotation races, disconnect/reconnect/backoff, wrong VIN rejected, SUBACK failure, 429, null/units, out-of-order, duplicate payloads and REST string/MQTT number normalization; mock first |
| Maintenance | 81925+5000=86925, 83914 -> 3011; month-only, earliest criterion, partial unknown, exactly due, month-end, interval edits, multi-work, no CBS reset, notification dedup and retry |
| History/cost | quote excluded, unknown not zero, prior owner excluded, allocations sum parent and not double counted, filtered export, no duplicate imports |
| Tires | transactional switch, concurrent attempts one active, overlap/reversed km rejected, unknown baseline, archived history, track km not double added |
| Fuel | auto first/manual first/replayed duplicate/dismiss/ambiguous two fills, confirmed only, full-to-full including partials, zero km, stale prices, wrong grade, actual price override |
| Stats | gaps unknown not zero, matching period denominator, no lifetime owner assumptions, empty heatmap and charts, seasonal comparison with coverage |
| Mods/track | custom fields optional, category change preserves entered values, replace/remove history, snapshots stable after current edit, missing laps, aliases/layout scope, linked expenses |
| Factory/gallery | original options immutable except explicit correction, quota concurrent reservations, malformed upload, EXIF removal, no video blobs, safe metadata links, album ref deletion |
| Sharing/export | expiry/revocation, asset authorization, redacted invoice scope, PDF/JSON/CSV accuracy and no formulas injection in CSV, download permissions |
| Ops | worker restart without duplicate session, restore DB/files to fresh environment, key rotation/recovery, disk threshold, rollback migration plan, no secrets in logs |

Live acceptance after owner explicitly enables: repeat Python-like baseline/mapping/container snapshot; MQTT start/end of normal drive; compare DB/vehicle display and timestamp; test token refresh across expiry and reconnect; verify no extra connections and no excessive REST requests. Do not assume 34 attributes available. Before friend beta manual use: auth, isolation, upload, sharing, deletion, backup restore, legal notice. BMW friend beta separate legal gate.

## Milestone 2 automated coverage

`pnpm test:integration` first requires `APP_ENV=test`, the exact loopback `mboard_test` name, matching migration/runtime endpoints, distinct roles, and the connected database identity. It drops only that database's schemas, applies every committed migration, then executes against real PostgreSQL runtime and migration roles. Coverage includes public signup and cross-Origin denial; admitted versus pending/orphaned users; interrupted registration retry; invitation expiry/revocation/replay/concurrent reservation and consume/revoke races; concurrent first-admin promotion; required email verification; password reset and existing-session revocation; explicit runtime grants; member/member and administrator/member tenant denial; raw RLS-forged writes; three-vehicle archive/selection and concurrent archive/select; unknown versus zero; odometer future time, exact replay, identical-time conflict, historical insertion, chronology review, and cross-tenant denial.

Playwright uses dedicated synthetic verified/admitted accounts in `mboard_test`, never development data. It starts a fresh server bound to `127.0.0.1:3100`, never reuses the development server, and caps workers to the four-connection test pool. Desktop/mobile coverage includes anonymous UI/API denial, member denial of administrator invitations, same-Origin mutation enforcement, no-store/referrer/robots headers on secret pages, login, empty-garage onboarding, vehicle creation, odometer entry, persisted Overview display, tenant-forged API IDs, all eleven protected routes, mobile dialogs/navigation, no Diagnostics route, and overflow/metric layout at 320, 390, and 1440 pixels. BMW and external email/network services are not used.

## Milestone 3 automated coverage

The integration command first performs a synthetic upgrade from migrations 0000–0002. It proves the model preflight aborts before alteration, then corrects only the synthetic record, applies 0003, and verifies vehicle/owner/odometer identities and relationships survive while the nickname column is removed. It then recreates only guarded `mboard_test`, applies all migrations fresh, provisions a synthetic worker login, and runs PostgreSQL tests.

BMW unit/integration coverage includes PKCE/device states, bounded fixed-origin REST parsing, refresh-token preservation/rotation, AES-GCM context/tamper failure, redaction, MQTT TLS/QoS/topic/VIN/SUBACK/queue/reconnect behavior, descriptor null/unit/type/range handling, REST-string/MQTT-number dedup, worker retry bounds, sync claiming/retry, token CAS and lease fencing, duplicate/out-of-order/same-time conflict handling, monotonic latest, availability, BMW-provenance odometer history, raw retention, least-privilege worker grants, and app/worker cross-tenant negatives. Browser coverage adds mock Settings/Overview state, disabled personal authorization, and forged BMW telemetry/connection IDs on desktop/mobile. No test makes an external BMW request.
