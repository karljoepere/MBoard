# Decision register and unresolved questions

This register complements the detailed specs. Scope decisions in the prose override text baked into mockup images. Do not implement invented figures or features visible only in images.

## Agreed
- Personal-first, 5–10 invited accounts initially, one or multiple vehicles per owner. Separate tenants, manual use possible without BMW. Future product/native app possible, no premature microservices or billing.
- English dark-first responsive web/PWA, MBoard branding; eleven routes, no Diagnostics. Overview no duplicated timeline; Action Items = Issue or Task in Maintenance. Mobile + menu.
- Custom editable distance/time intervals OR, CBS informational. Email approaching/due and optional overdue, no fuel/fault spam. Use actual timestamps and sources. Canonical events/costs shared across all views.
- History: left timeline/right details, cost and attachments first; optional photos last. Recorded and estimated expenses distinguished, no lifetime ownership claim. Parts derived only from recorded work, not inventory.
- Unlimited tire sets including track, one active full set; mileage/usage periods only, no tread/pressure/temp or separate wheel register. Modifications flexible fields, no weight estimates or Stage 0. No guessed power or current configuration duplicate.
- Fuel: five main Estonian chains + Other; same original logo across themes and initials fallback. Preferred grade separate from fuel type, default gasoline M 98, compatible alternatives allowed. Auto refuel candidates only; manual record wins; dedup and ambiguous review.
- Track: user supplies optional lap times and reports, no live GPS, no assumed timing data, circuit aliases, setup snapshot. Actual track distance subset of tire mileage. Factory: Overview/Option Codes/Build Sheet only.
- Gallery single page, 500MB photos/user, 20MB input, max 2560px optimized WebP, no video blobs, URL links + supported thumbnail/fallback. Documents separate 250MB initial proposal; adjust after measuring. Guest links scoped and revocable, no sensitive default access. Invite-only admin and manual-first friends.
- Stack: Next.js/React/TS, pnpm, Tailwind/shadcn, Lucide, Recharts, optional Motion, PostgreSQL/Drizzle, Better Auth, Zod, MQTT.js worker, Sharp, Resend, Docker Compose/Caddy, Vitest/Playwright. API boundary for future app. Local dev first; one EU VPS (4–8GB, prefer 8GB) later. No purchase yet.

## Verify before implementation or rollout
| Item | When | Decision / blocker |
|---|---|---|
| Exact package versions & local Node/pnpm/Docker availability | 1–2 | inspect installed tooling and current docs, pin compatible versions; do not invent versions |
| Final logo asset | 1 | approved stripes/wordmark concept only; create SVG draft for review, not official BMW logo; rights review before public launch |
| BMW terms and multi-user processing | 3 / before connected beta | owner personal test verified; hosted friends/production require explicit authorization; admin help not workaround |
| BMW refresh/token TTL, quota, topic/account, REST container and image endpoint | 3 | verify current official documentation and test under owner consent, no uncontrolled requests |
| Other telematics/DTC/CBS details | 3+ | no confirmed support beyond tested descriptors; conditional UI, never infer no faults |
| Invoice/AIR import, dates, ownership and missing costs | 5+ | private draft only; check originals, user notes and duplicates; no guessed fields |
| Actual tire usage periods | 6 | user confirms installation dates/km; current set is known, baseline not |
| Fuel price provider / logo rights | 7 | verify API access, attribution, freshness, terms and permitted assets; fallback if unavailable |
| Circuit maps | 9 | find rights-cleared/authorized SVG or user uploads; fallback flag icon; no generated inaccurate geometry |
| Complete factory codes and BMW vehicle image rights | 10 | source verification, no paid VIN decoder solely for this purpose |
| Guest link expiry defaults, quota, retention, privacy | 11–12 | proposed settings (7 day default, separate docs quota, data retention) refine with owner and legal checks |
| Exact hosting provider, domain, cost & backup storage | 12 | recheck actual checkout, tax and availability, load/restore test before purchase |
| Native app, commercialization and broader model support | Future | require product/legal review, observed usage and new scope |

Scope tradeoffs: no OBD, GPS, live track timing, direct video uploads, refuel reminders, estimated health score, generic AI insights, public registration, subscription tiers, price scraping, auto market valuation, complex microservices. These are deliberate exclusions, not unfinished MVP bugs.
