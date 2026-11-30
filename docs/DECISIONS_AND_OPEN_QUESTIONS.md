# Decision register and unresolved questions

This register complements the detailed specs. Scope decisions in the prose override text baked into mockup images. Do not implement invented figures or features visible only in images.

Current phase: M0–M5c are approved and merged; the current `main` baseline is `9bd7a28965f21a6664abeac966d6f1451df626b5` (M5a through PR #7, M5b through PR #8, M5c through PR #9). Milestone 5d — UI polish is implemented on `feat/m5d-ui-polish` and awaits owner review.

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

- ~~Garage layout review~~ — closed by M5d: existing vehicles are listed first (selected first, archived last), and "Add vehicle" is a button that opens the add form inline. Moving vehicle editing and manual odometer entry into dialogs was not adopted; both stay inline disclosures/forms. Archived vehicles now follow the add button, which makes them less prominent. See UI_SPECIFICATION §11.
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

## Milestone 5b decisions (owner-approved M5b scope)

- **Split.** M5 is now M5a (maintenance and history core, merged), M5b (private file storage and attachments on service events, expenses and action items, this scope) and M5c (the owner-authorized guided import of the real service history).
- **Allowed types and limits.** PDF, JPEG, PNG and WebP, detected by magic bytes only. SVG, HEIC (with the message "HEIC isn't supported — please export the photo as JPEG"), executables, archives and everything else are rejected. At most 20 MB per file, enforced while streaming. A 250 MB stored-bytes quota per owner across all vehicles, reserved transactionally; a lower value is permitted only in tests. The separate 500 MB gallery quota stays with M10.
- **Sharp processing and metadata stripping.** `sharp@0.35.5` (the newest version clearing the package-age policy; already in the lockfile through Next) is the one new dependency. Images are decoded under an 80-megapixel limit, EXIF-oriented, stripped of all metadata including GPS, XMP and ICC, and re-encoded as WebP with the long edge capped at 2560 px and no upscaling; only the processed output is stored. PDFs are structurally checked and stored unchanged.
- **Local private storage behind an interface.** A `FileStorage` port with one local-directory implementation under random UUID keys. `MBOARD_STORAGE_DIR` is validated at startup, outside everything Next serves, defaults to the ignored `.mboard-storage/` in development and is required in production. An S3-compatible implementation is left for M12. The directory has no backup until M12.
- **One file per many records, with last-link deletion.** A file can be attached to several records of the same vehicle by reference. Removing the last link, or deleting the last record a file is attached to, deletes the file only after an explicit confirmation that states it.
- **No Documents list yet.** History shows attachments inside event and expense details only; a vehicle-wide Documents list, thumbnails, gallery/albums, malware scanning and upload rate limits are not part of M5b.
- See ADR-016.

## Milestone 5d decisions (owner-approved M5d UI polish)

- **Scope.** A focused polish of pages built in M4–M5c: History layout, pagination, year headings and row text; Maintenance action items; the Overview card order; My Garage. No migration, no new dependency, no new route except the read-only paginated History endpoint.
- **History pagination.** 20 entries per page with "Show more" (resolved; previously History loaded every entry). Keyset order: newest earliest-possible date, then most recently created, then entry key descending. The cursor is an opaque, versioned, URL-safe sort key without owner or vehicle; the server composes the caller's own filtered timeline first. The recorded-costs line always covers the full filtered set. Pagination is applied to the composed timeline in memory (the same set the costs line needs); SQL-level paging is a possible later optimisation behind the same API contract. See API.md.
- **Year headings.** Grouped by the year of the earliest possible date; real `h2` headings, sticky per year group; no scroll indicator.
- **Action items.** Issues and Tasks are separate lists (two columns from 1024 px, a switch below); the Type filter is removed. Maintenance order is priority → deadline (none last) → newest first. The Overview "Open action items" card keeps its existing selection (priority → deadline → oldest first; unchanged) and uses the same priority badge. Compact rows also show "Completed" when the status filter lists completed items, so completed and open items stay distinguishable under "All".
- **Priority badge tokens.** `priority-high` #F87171, `priority-medium` #D5A351, `priority-low` #A1A5AF; text always shown; WCAG AA verified (DESIGN_SYSTEM).
- **Overview order.** Maintenance, Open action items, Recent history, 12 V battery. **Open:** the battery card's eventual Overview placement is revisited after M8 (Statistics), when the remaining Overview sections are known.
- **My Garage.** Closes the garage layout review (see "Deferred Settings polish"). Inline add form rather than a dialog, matching the page's inline editing.
- **Follow-ups (owner-approved).** Test-only sign-in rate-limit override (honoured only with APP_ENV=test; client IPs stay untrusted). The overdue/error red is split into an AA-safe text token `danger` (#F4646E) and an unchanged fill token `danger-strong` (#DE303B). Enabled buttons get the pointer cursor through one base rule. The logo links to Overview. Measurement ages refine the M4 rule: relative only while newer than seven days, the Tallinn date from seven days, the exact time in a `<time>` tooltip and screen-reader text; the disconnected status line is unchanged.
