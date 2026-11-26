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
