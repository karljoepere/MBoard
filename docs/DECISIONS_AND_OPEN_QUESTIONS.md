# Decision register and unresolved questions

This register complements the detailed specs. Scope decisions in the prose override text baked into mockup images. Do not implement invented figures or features visible only in images.

Current phase: M0–M4 are approved and merged; the current `main` baseline is `710e2db7634fc630bf4737fc342531d9626305ae` (M4 through PR #5, the line-ending chore through PR #6). Milestone 5a — Maintenance & History core is implemented on `feat/m5a-maintenance-history` and awaits owner review.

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
| BMW refresh/token TTL, quota, topic/account, REST container and image endpoint | 3 | owner-only authorization, container detail/reuse, REST, MQTT and one automatic refresh/resubscription passed locally; failure paths, remote revocation and hosted use remain gated |
| Four optional approved BMW descriptors | 3+ | battery replacement descriptor name independently documented; CBS and short/long weekly-distance wire semantics remain candidates pending authoritative/live verification; do not request them live yet |
| Invoice/AIR import, dates, ownership and missing costs | 5+ | private draft only; check originals, user notes and duplicates; no guessed fields |
| Actual tire usage periods | 6 | user confirms installation dates/km; current set is known, baseline not |
| Fuel price provider / logo rights | 7 | verify API access, attribution, freshness, terms and permitted assets; fallback if unavailable |
| Circuit maps | 9 | find rights-cleared/authorized SVG or user uploads; fallback flag icon; no generated inaccurate geometry |
| Complete factory codes and BMW vehicle image rights | 10 | source verification, no paid VIN decoder solely for this purpose |
| Guest link expiry defaults, quota, retention, privacy | 11–12 | proposed settings (7 day default, separate docs quota, data retention) refine with owner and legal checks |
| Exact hosting provider, domain, cost & backup storage | 12 | recheck actual checkout, tax and availability, load/restore test before purchase |
| Native app, commercialization and broader model support | Future | require product/legal review, observed usage and new scope |

Scope tradeoffs: no OBD, GPS, DTC/fault memory, Check Control, coolant temperature, tire pressure/temperature, live track timing, direct video uploads, refuel reminders, estimated health score, generic AI insights, public registration, subscription tiers, price scraping, auto market valuation, complex microservices. These are deliberate exclusions, not unfinished MVP bugs.

## Milestone 4 planning items — resolved (owner-approved M4 scope)

- Overview subtitle: mode-aware; no reference to manual measurements when BMW data is shown.
- Timestamps: one shared formatter renders absolute Europe/Tallinn times and neutral relative ages on Overview and for the Settings BMW connection timestamps.
- UI refresh: a client refresher calls `router.refresh()` every 60 s only while the tab is visible and health is `live` or `connected_not_streaming`, plus once on visibility/focus; no overlap, no provider call, no new endpoint.
- Freshness: the generic stale marker is replaced by per-value age plus a connection health (`none`, `live`, `connected_not_streaming`, `action_needed`, `disconnected`) that keeps stream subscription, last REST synchronization and measurement time separate. Field-specific stale thresholds were not introduced.
- Fuel percentage: BMW-reported when available; otherwise a labelled whole-percent estimate from the vehicle's tank capacity (cap 100 between 100–105 %, suppressed above 105 %); never both.
- Disconnected history: last values remain visible through the retained disabled link and its provider mode. The state appears once, in one status line, for example "Disconnected 28 Nov 2026, 14:56 · last successful sync 28 Nov 2026, 13:45 · showing last received values"; a link disabled by a VIN change or archive while the connection is not disconnected reads "BMW link inactive since <time>" (M4 review correction).
- Garage layout: not redesigned in M4 (deferred); only its odometer submission logic was extracted for reuse.
- See ADR-014 for the read model and health derivation.

## Deferred Settings polish

Recorded during the M4 review; not implemented and not scheduled. Each needs its own owner-approved task.

- Garage layout review: list existing vehicles first, open add-vehicle on click, move vehicle editing and manual odometer entry into compact dialogs, and make archive less prominent.
- Compact active-session list: one line per session such as "Chrome on Windows · current session · expires …", with the full user agent available as a tooltip.

## Milestone 5a decisions (owner-approved M5a scope)

- **Split.** M5 is split into M5a (maintenance and history core, this scope) and M5b (private file storage and attachments on events, expenses and action items, then the owner-authorized guided import of the real service history).
- **Catalogue.** A built-in catalogue of thirteen common maintenance names with no default intervals, plus owner-defined custom types. Catalogue names are code constants with a database CHECK; custom types are owner-scoped rows. No owner-specific intervals are seeded for anyone.
- **Manual baseline.** A schedule may carry a user-entered "last done" date and/or km. It is labelled as a baseline, is not a service event, and is replaced by any later performed, linked work item.
- **Event odometer.** The odometer entered on a service event is stored on the event only and is never inserted into odometer history.
- **Edit and delete with audit.** Edits and deletes require UI confirmation and write safe audit summaries without free text. Deleting an event deletes its work items and, after explicit confirmation, its linked expenses; resolved action items are unlinked.
- **One expense per payment.** No allocations or splits; an unknown amount is null, never zero; estimates are never expenses.
- **No CBS UI.** BMW CBS stays stored-only until its descriptor data is verified.
- **Due states now, reminders later.** Overdue/due/approaching/ok/unknown (with partial) are computed on read in M5a; reminder delivery and its deduplication are M11.
- **History.** A timeline of service events and standalone expenses with type, category and date-range filters, recorded costs plus an unknown-amount count, and edit/delete; no documents tab, parts tab or export (M5b or later). Recorded costs are never called a total ownership cost.
- **Overview sections.** A compact maintenance section (most urgent schedule as "next service" plus up to two more non-OK schedules, or one setup link when the vehicle has no schedules), open action items (top three) only when any exist, and the three most recent History entries only when any exist.
- **VIN policy.** A VIN verified by any personal BMW link row (enabled or disabled) is locked (`409 vin_locked`; UI: "This VIN was verified by BMW. To track a different car, add it as a new vehicle."). Mock links do not lock. Setting a missing VIN needs no confirmation; changing or clearing an existing unverified VIN requires `confirmVinCorrection: true` and a UI confirmation that this is the same car. The existing link disabling on a VIN mismatch remains as defense in depth. See ADR-015.
