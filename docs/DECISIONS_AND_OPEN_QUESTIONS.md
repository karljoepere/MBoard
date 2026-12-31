# Decision register and unresolved questions

This register complements the detailed specs. Scope decisions in the prose override text baked into mockup images. Do not implement invented figures or features visible only in images.

The current status is in [PROGRESS.md](PROGRESS.md). Decisions since Milestone 12e are recorded in their ADRs only (ADR-029 to ADR-033), except the one for `v0.20.1` below.

## Next service on the Overview (owner decision, 31 Dec 2026, `v0.20.1`)

- **Rule, only when every active schedule is OK:** the card names the schedule with the fewest kilometres left and the one with the fewest days left; one line when they are the same, both with equal emphasis when they differ. A tie goes to the larger used share of the interval, then the name.
- **Reason:** the card showed the schedule that had used the largest share of its interval. That can be the wrong one: a cabin filter with 17,000 km and 370 days left was shown, although the engine oil had 6,000 km and 250 days left (invented numbers).
- **Not done:** kilometres and time are never converted into each other; no driving averages and no forecast.
- **Unchanged:** the card when any schedule isn't OK, and the order of the Maintenance page, the reminders and the guest page.

## Agreed
- Personal-first, 5–10 invited accounts initially, one or multiple vehicles per owner. Separate tenants, manual use possible without BMW. Future product/native app possible, no premature microservices or billing.
- English dark-first responsive web/PWA, MBoard branding; eleven routes, no Diagnostics. Overview no duplicated timeline; Action Items = Issue or Task in Maintenance. Mobile + menu.
- Custom editable distance/time intervals OR, CBS informational. Email approaching/due and optional overdue, no fuel/fault spam. Use actual timestamps and sources. Canonical events/costs shared across all views.
- History: left timeline/right details, cost and attachments first; optional photos last. Recorded and estimated expenses distinguished, no lifetime ownership claim. Parts derived only from recorded work, not inventory.
- Unlimited tire sets including track, one set on the car at a time; mileage/usage periods only, no tread/pressure/temp. Wheels are a separate record since M6 (owner decision 1 Dec 2026, ADR-018); distance follows the tires. Modifications flexible fields, no weight estimates or Stage 0. No guessed power or current configuration duplicate.
- Fuel: five main Estonian chains + Other with coloured initial badges (logos dropped in M7). Preferred grade separate from fuel type, default gasoline 98, 95 allowed; diesel Diesel only. Auto refuel candidates deferred (M7 decisions below).
- Track: user supplies optional lap times and reports, no live GPS, no assumed timing data, circuit aliases, setup snapshot. Actual track distance subset of tire mileage. Factory: Overview/Option Codes/Build Sheet only.
- Gallery single page, 500MB photos/user, 20MB input, max 2560px optimized WebP, no video blobs, URL links + supported thumbnail/fallback. Documents separate 250MB initial proposal; adjust after measuring. Guest links scoped and revocable, no sensitive default access (as built in M11b: costs, documents and photo places off; the VIN on by owner decision, ADR-025). Invite-only admin and manual-first friends.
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
| Actual tire usage periods | 6 | resolved by M6: the owner enters the real sets, wheels and periods by hand (month precision and unknown km allowed); nothing is seeded |
| Fuel price provider / logo rights | 7 | Closed 5 Dec 2026: fuel prices and logos dropped (no licence, user-reported and stale data); chains use coloured initial badges (ADR-019) |
| Circuit maps | 9 | find rights-cleared/authorized SVG or user uploads; fallback flag icon; no generated inaccurate geometry |
| ~~Complete factory codes and BMW vehicle image rights~~ — closed in M10a (ADR-022) | 10a | facts and codes come from the owner's own CarData archive and hand entry from the BMW AIR report, with their source; no VIN decoder. The image is the render in the owner's own CarData archive, shown to its owner and, since M11b, on the guest page of that vehicle's links (owner decision of 11 Dec 2026, ADR-025) |
| ~~Guest link expiry defaults~~ — closed in M11b (ADR-025); quota, retention, privacy | 11–12 | links last 1, 7 (default) or 30 days, never longer; per-link choices with costs, documents and photo places off and the VIN on. Backup retention closed in M12a (7 daily, 4 weekly, 3 monthly; ADR-026); captured development emails are never kept in production. Still open: retention of deleted accounts' data and the legal/privacy check before inviting friends (M13) |
| ~~Exact hosting provider, domain, cost & backup storage~~ — closed in M12a (ADR-026) | 12 | Planned OVHcloud VPS-1 (≈ €3.81/month excl. VAT) was sold out; production runs on a netcup VPS 500 G12.5 (€9.90/month incl. VAT, monthly; ADR-026 amendment of 21 Dec 2026). `mboard.ee` at zone.ee (€8.37/year excl. VAT), restic to Backblaze B2 (EU, free under 10 GB), Resend free tier. Live since 21 Dec 2026; the owner's first restore drill on the PC from a production backup passed. |
| Native app, commercialization and broader model support | Future | require product/legal review, observed usage and new scope |

Scope tradeoffs: no OBD, GPS, DTC/fault memory, Check Control, coolant temperature, tire pressure/temperature, live track timing, direct video uploads, refuel reminders, estimated health score, generic AI insights, public registration, subscription tiers, price scraping, auto market valuation, complex microservices. These are deliberate exclusions, not unfinished MVP bugs.

## Milestone 4 planning items — resolved (owner-approved M4 scope)

- Overview subtitle: mode-aware; no reference to manual measurements when BMW data is shown.
- Timestamps: one shared formatter renders absolute Europe/Tallinn times and neutral relative ages on Overview and for the Settings BMW connection timestamps.
- UI refresh: a client refresher calls `router.refresh()` every 60 s only while the tab is visible and health is `live` or `connected_not_streaming`, plus once on visibility/focus; no overlap, no provider call, no new endpoint.
- Freshness: the generic stale marker is replaced by per-value age plus a connection health (`none`, `live`, `connected_not_streaming`, `action_needed`, `disconnected`) that keeps stream subscription, last REST synchronization and measurement time separate. Field-specific stale thresholds were not introduced.
- Fuel percentage: BMW-reported when available; otherwise a labelled whole-percent estimate from the vehicle's tank capacity (cap 100 between 100–105 %, suppressed above 105 %); never both.
- Disconnected history: last values remain visible through the retained disabled link and its provider mode. The state appears once, in one status line, for example "Disconnected 28 Nov 2026, 14:56 · last successful sync 28 Nov 2026, 13:45 · showing last received values" (since 21 Dec 2026 "… · last data received <time> · …", owner's pilot finding, ADR-014 amendment); a link disabled by a VIN change or archive while the connection is not disconnected reads "BMW link inactive since <time>" (M4 review correction).
- Garage layout: not redesigned in M4 (deferred); only its odometer submission logic was extracted for reuse.
- See ADR-014 for the read model and health derivation.

## Deferred Settings polish

Recorded during the M4 review; not implemented and not scheduled. Each needs its own owner-approved task.

- ~~Garage layout review~~ — closed by M5d: existing vehicles are listed first (selected first, archived last), and "Add vehicle" is a button that opens the add form inline. Moving vehicle editing and manual odometer entry into dialogs was not adopted; both stay inline disclosures/forms. Archived vehicles now follow the add button, which makes them less prominent. See UI_SPECIFICATION §11.
- ~~Compact active-session list~~ — closed by M11a (one row per session, the full user agent as a tooltip). Original note: one line per session such as "Chrome on Windows · current session · expires …", with the full user agent available as a tooltip.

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
- **Overview order.** Maintenance, Open action items, Recent history, 12 V battery. ~~**Open:** the battery card's eventual Overview placement is revisited after M8 (Statistics), when the remaining Overview sections are known.~~ **Closed by the M6 follow-up (1 Dec 2026):** the 12 V battery is the fourth primary card; see the M6 follow-up decisions.
- **My Garage.** Closes the garage layout review (see "Deferred Settings polish"). Inline add form rather than a dialog, matching the page's inline editing.
- **Follow-ups (owner-approved).** Test-only sign-in rate-limit override (honoured only with APP_ENV=test; client IPs stay untrusted). The overdue/error red is split into an AA-safe text token `danger` (#F4646E) and an unchanged fill token `danger-strong` (#DE303B). Enabled buttons get the pointer cursor through one base rule. The logo links to Overview. Measurement ages refine the M4 rule: relative only while newer than seven days, the Tallinn date from seven days, the exact time in a `<time>` tooltip and screen-reader text; the disconnected status line is unchanged.

## Milestone 6 decisions (owner-approved, 1 Dec 2026)

- **Model (replaces "no separate wheel registry").** Wheel sets and tire sets are separate records; distance follows the tire set. Usage periods carry a wheel-set snapshot, month or exact dates and optional exact/approximate km. Status is derived (On car, Stored, Archived). Delete only never-used records, otherwise archive. See ADR-018.
- **Types.** Summer, Winter – friction, Winter – studded, All-season, Track, Other; no UHP or further subtypes and no DOT field (DOT and similar details go in notes). Icons: Sun, Snowflake (both winter types), SunSnow, Flag; Other has none.
- **Distance states.** Exact, approximate (≈), lower bound (≥, "Earlier use not recorded") and unknown; never zero for unknown. An open period without a newer reading counts 0 ("No reading since the swap"); a reading below the open start is a surfaced conflict.
- **Overlap enforcement.** Service-level check under a per-vehicle advisory lock plus the one-open-period partial unique index; no exclusion constraint because `btree_gist` is not installed. Month dates compare by earliest/latest day.
- **Switch.** One transaction with an optional fitting-cost expense (Wheels & Tires, linked to the incoming set, dated the switch); idempotent; stale state returns a conflict; odometer chronology conflicts need a confirmed review; no odometer observation is created. "Change wheels" for the mounted set keeps its distance running.
- **Expenses.** Any expense may link to a tire set ("Tire set" in More details); the set detail totals its linked expenses from the canonical rows. PATCH requires `tireSetId` like the other editable fields.
- **Photos** on tire sets only (M5b attachments); no wheel photos.
- **Overview primary cards** are Odometer, Fuel (fuel and range merged) and Current tire setup (revises M4). The Overview cards use no " · " separators.
- **Same-day swaps.** A set mounted and switched again on the same day is valid; the km chronology orders periods by which can precede the other (found and fixed during M6 E2E).

### Deferred (recorded, not scheduled)

- Track-only distance as a subset of tire distance (track days milestone).
- A studded-tire season reminder (M11 notifications).
- Tire swaps as entries in the History timeline (today the fitting cost appears as an expense only).
- ~~A disk clean-up chore: a `pnpm clean` script and Playwright artifacts kept on failure only.~~ Closed by the test-infrastructure chore (see below).
- The remaining " · " separators outside the Overview cards, for the owner to decide while testing: attachment rows and the upload usage line (`attachments-section.tsx`); BMW connection details in Settings (`bmw-cardata-settings.tsx`); the My Garage identity line (`garage-manager.tsx`); action-item row facts and expanded details (`action-items-panel.tsx`); the Log maintenance review cost line and odometer hint (`log-maintenance-form.tsx`); the collapsed "More details" summary (`more-details.tsx`); previous-owner rows and "Previous owners · N known jobs" (`previous-owners-section.tsx`, `maintenance-presentation.ts`); the "partial" status suffix (`schedule-status.tsx`); History detail labels, work items and linked expenses and History row meta (`history/page.tsx`, `history-presentation.ts`); the Maintenance odometer line, next-due lines, last-performed text and recorded-costs line (`maintenance/page.tsx`, `maintenance-presentation.ts`); event choice labels (`eventChoiceLabel`); the Overview connection status line below the hero (`overview-presentation.ts`, not a card); and the browser tab title template "%s · MBoard" (`app/layout.tsx`).

## Milestone 6 follow-up decisions (owner UI feedback, 1 Dec 2026)

- **12 V battery placement closed.** The battery is the fourth Overview primary card (Odometer, Fuel, Current tire setup, 12 V battery; each only with data, so manual vehicles never get it). This closes the M5d item "battery placement revisited after M8". The secondary grid is Next service | Open action items, then Recent history at the full width; later milestones (M7 fuel summary, M8 costs) add their cards to this grid.
- **Primary grid breakpoints.** One column below 768 px, 2 × 2 from 768 px, four across from 1280 px (about 240 px per card); at 1024 px four columns would leave about 180 px per card, so 2 × 2 continues up to 1280 px.
- **Source and age on one line.** "BMW (2 d ago)", "Manual (3 d ago)", "BMW (21 Nov 2026)"; the M5d age rules, the exact time in the `<time>` tooltip and the screen-reader text are unchanged. Secondary age lines follow the same pattern ("Percentage (3 h ago)", "Range (3 h ago)", "State of charge (5 h ago)").
- **Subtitle and metadata.** The Overview subtitle is "Your car at a glance" in every mode (the mode badge and value labels carry provenance, the status line any disconnect). The vehicle card shows the known model metadata on one line, "F87 · 2020 · S55" — the dots are allowed in this dense metadata line.
- **Tire icon.** A custom Lucide-grid tire-and-rim icon replaces `Disc3` for the Overview card, the Wheels & Tires navigation item and its page header.
- **Archive with wheels.** Archiving a stored set can archive its current wheels in the same transaction ("Also archive the {wheels} wheels", unticked by default; `POST …/archive` with `{ alsoArchiveWheels: true }`, `meta.wheelsArchived`). "Used by" lists archived sets as "(archived)"; wheels referenced only by archived sets can be archived (unchanged rule, now visible).
- **Tire-set photos are images only** (JPEG, PNG, WebP), enforced server-side on upload and on linking an existing file (`415 image_required`); PDFs stay allowed on every M5b target.
- **Forms.** "Same front and rear" sits above the axle fields; example placeholders that look like real values were replaced by hints.
- **M10 (recorded, not scheduled): vehicle image on the Overview vehicle card.** An image of the owner's car on the right side of the vehicle card, like the MyBMW app, in the owner's real colour. Use a BMW-provided image only if CarData offers one and its terms allow storing it — this needs verification and a separately approved live request; otherwise the owner's own photo through the gallery.

## Milestone 7 decisions (owner-approved, 5 Dec 2026)

- **Scope.** A simple manual fuel log with spending statistics (ADR-019). Dropped: the Fuel Prices tab and price adapter (Liitrihind.ee is user-reported, had no fresh 98 price nationally on 4 Dec 2026 and has no licence; prices vary by up to 35 c and change several times a day; no permitted chain feed) and original chain logos (coloured initial badges instead). Deferred: BMW refuel candidates, consumption (l/100 km), full-to-full, fuel €/km, odometer and full-tank fields, receipt attachments, the Overview fuel summary card (the BMW Fuel primary card is unchanged). No "log may be incomplete" disclaimer.
- **Refuel fields.** Station, grade, litres, total paid, date and time; price per litre derived (3 decimals), averages weighted.
- **Grades.** Gasoline/hybrid 98 and 95 (default the preferred grade, else 98); diesel Diesel; electric/other/unset no refuels, with the reason shown.
- **Stations.** Owner-level, created implicitly from chain + location, unique case- and whitespace-insensitively, renamable everywhere with collisions refused; no delete.
- **Expenses.** One fuel expense per refuel, written in the same transaction and enforced by the database; the generic expense UI/API refuses to change it. Refuels stay out of History, Overview Recent history and Maintenance; M8 reads them as canonical expense rows.
- **Fuel page.** Route `/fuel-consumption` and nav item kept, title "Fuel"; year filter, summary, top 3 stations, monthly spending and price-per-refuel charts only when meaningful, list with "Show more", station rename.
- **Owner review decisions (5 Dec 2026):** the navigation label is "Fuel" (route unchanged); Recharts is approved (it is in the AGENTS.md stack); the monthly chart keeps a continuous time axis, but months without refuels get no bar and no €0 value and are omitted from "Show as table"; each refuel row's Delete (and Edit) button has a unique accessible name (the shared confirm dialog gained `triggerAccessibleName`).

## Milestone 12d decisions (owner-approved, 21 and 26 Dec 2026; ADR-028)

- One reminder email per user and day at 08:00 Europe/Tallinn, only when there is something to say, grouped by vehicle.
- Maintenance: once when coming up (the app's 1,000 km or 30 days), once when due. Issues and tasks: 7 days before and on the day. BMW: when it needs a sign-in, and once more after 3 days.
- Three switches in Settings › Account, on by default; what was missed while off isn't sent later. Own, active vehicles only.
- Every page-level "Add …" button has the plus icon and "Log maintenance" the wrench.

### Implementation interpretations (agent, pending review)

- An uncertain delivery is repeated only the same day with the same idempotency key, and never on another day. A reminder can therefore be lost in a rare double failure, rather than sent twice.
- Tasks in progress count as open for deadline reminders.
- A deadline that passed without its "due" email gets it once, worded in the past.
- Turning a type off and on again before the next 08:00 changes nothing.
- `MBOARD_REMINDERS=off` was added as an optional emergency stop.

## Milestone 12c decisions (owner-approved, 26 Dec 2026; the owner's iPhone sweep of 22–26 Dec 2026)

- M12c is polish, help and performance; email reminders move to M12d, and Track Days follows as its own milestone. No migration, no new dependency, no data-model change.
- App pages lose the description line under the title; sign-in, reset and invitation pages keep theirs.
- Overview: "today, HH:MM"/"yesterday, HH:MM" in the status line; no provider chip in the hero; "Synthetic mock" stays visible for mock vehicles (ADR-014 amendment).
- Expenses gets "Add expense" (reusing the existing dialog and API) and the All-time Cost per km; ADR-020 amended (owner's finding, 26 Dec 2026).
- Gallery shows 6 albums, then "Show all albums (n)"; 30 photos a page. My Garage shows 10 odometer readings, then "Show all (n)".
- The mock BMW connection is hidden in production; Track Days is hidden and `/track-days` is a 404; Settings › Help with ten static guides.
- A new database index needs a migration: the performance work stops and reports instead of adding one.

### Implementation interpretations (agent, pending review)

- **Fuel summary:** the Refuels card is removed and its count becomes Total spent's sub-line ("3 refuels"); three cards, Total spent spanning both columns on phones. A lone count was the weakest card and made the phone grid end with a single tile.
- **Cost per km precision:** the odometer at purchase (`vehicles.acquisition_km`) has no precision column, so it counts as exact; "≈" comes from the latest reading or an approximate amount. Marking the purchase odometer approximate would need a migration (not done).
- **Mock connection in production:** besides hiding the button, `POST /api/v1/bmw/connections` with `mode: "mock"` answers `403 mock_unavailable` when `APP_ENV=production`, so the hidden action can't be reached by hand. Existing mock connections can still be disconnected.
- **Track Days route:** the page file and the unused placeholder component are deleted rather than kept behind a flag, so `/track-days` falls to the app's normal not-found page (like `/diagnostics`). The milestone adds its route back.
- **Help disclosure:** native `<details>/<summary>` in a small shared `Disclosure` component (also used by the guest page's groups) instead of a new widget.
- **Bundle size:** `packages/domain` is marked `"sideEffects": false` (no module runs code at import), cutting about 41 KB gzip from every dashboard page (TESTING "Performance baseline").
- **Wording sweep:** developer words ("deterministic", "honest", "explicit", internal state names) were replaced in user-facing text; the list is in the M12c report and PROGRESS.

### Open (owner decision)

- **Caching private files:** gallery thumbnails stay `private, no-store`. `private, no-cache` with an `ETag` would keep every request authorized and save the bytes with `304`, but leaves private photos in the browser's disk cache after sign-out. A long `max-age` is ruled out (a cached file would outlive deletion, revocation and sign-out). See TESTING "Performance baseline".

### Future ideas (recorded from the sweep; not requirements, not scheduled)

- A light theme.
- Estonian as a second language.
- Kilometres per month and per year.
- "At your pace" due dates for distance schedules (a date estimated from the owner's own driving).
- Tire cost per 1,000 km.
- A 12 V battery voltage trend.
- Fuel consumption (needs full-tank and odometer fields; ADR-019 deferred list).

## Milestone 12b decisions (owner-approved, 21 Dec 2026; ADR-027)

- **Split:** 12b = two-factor sign-in only; **12c** = email reminders, performance checks and the owner pilot's findings.
- **Factor:** an authenticator app (TOTP, 6 digits, 30 s) plus 10 one-time backup codes. The owner uses the iPhone home-screen app and a Windows PC. No SMS or email codes, no passkeys.
- **Remembered device:** "Remember this device for 30 days", off by default.
- **Optional per user,** off until turned on in Settings › Account; nobody is forced.
- **Recovery:** first a backup code; otherwise `mboard-ops reset-two-factor <email>` on the server (one account, one transaction, counts only). An administrator's reset button is M13.

### Implementation interpretations (agent, pending review)

- Better Auth's `twoFactor` plugin is used as shipped (1.7.27); its three gaps are closed around it (ADR-027): turning on signs out every other session and forgets remembered devices before the flag is written; a password change or reset, turning off and turning on forget every remembered device; `get-totp-uri`, `send-otp` and `verify-otp` are disabled (404). The library's non-transactional confirmation is repaired by the recovery command, not patched. Remembered devices are renewed for 30 days at each sign-in with them (library behaviour, accepted).
- The issuer is "MBoard" in production and "MBoard (local)" elsewhere.
- Rate limits per client IP: code checks 10 per minute, enable/disable/new codes 5 per minute (instead of the plugin's 3 per 10 s).
- `two_factors` has no `updated_at` (the plugin would never set it) and no RLS (grants only, like the other Better Auth tables).
- The QR code uses `lean-qr@2.7.4` (MIT, no dependencies), rendered as inline SVG; the CSP is unchanged.
- The turn-on dialog has three steps (password; QR code, key, link and the first code on one screen; backup codes), and says on the codes screen and on the card that the other devices were signed out.
- The "Done" tick is also required for new backup codes.

### Follow-up after the owner's UI test (21 Dec 2026)

- **Sign-in and sign-out move with a full page load** (`window.location.replace`) once the server has confirmed them, for password-only, app-code and backup-code sign-in, the sidebar's "Sign out", "Sign out and sign in again" and signing out this device in Active sessions. Reason: the owner once saw "Checking…" stay after an accepted backup code on the development server until a manual reload. The cause was not proven: the old `router.push` followed by `router.refresh()` in the same tick rendered the Overview twice (serially on the development server, so a slow Overview doubled the wait) and could be overtaken by another client transition; a full load can't be, and it drops the previous user's pages from the client router cache. The button keeps "Signing in…", "Checking…" or "Signing out…" until the new page loads; a sign-out the server refuses says "Sign-out failed. You are still signed in; try again." and stays on the page. `replace` also takes the left page out of the history.
- **The greyed-out "Sign in" button** stays disabled until hydration (the guard against an early native submit). Measured in the production build: hydration completes on a fresh load, after Back to the sign-in page while signed in and after Back following a sign-out; `/login` and `/` are `no-store`; no CSP violation. The one way found to keep it grey is a page script that never loads; the page then says so after 8 s by CSS alone ("Still loading. If the button stays grey, reload the page."). Whether the owner's case was the development server or production is still unknown.
- **The Overview status line shows when data last arrived** (owner's pilot finding, 21 Dec 2026; ADR-014 amendment): "Live · last data received 21 Dec 2026, 19:24", from the newest `telemetry_latest.updated_at` in the link's provider mode, through the stream or a REST snapshot; "no data received yet" without data. Settings › BMW CarData labels the REST time "Last full sync". No migration.
- **ADR-027 correction:** turning two-factor off needs the password and a valid session, not a fresh one (better-auth 1.7.27's `sensitiveSessionMiddleware` doesn't check the session's age).

### M12c decisions recorded (21 Dec 2026, not built)

- **Reminder emails** for maintenance schedules (when one is approaching and when it is due), for tasks with a deadline, and when the BMW connection needs signing in again.
- **One email when something is coming up and one when it is due**; everything of one day goes into a single morning email.
- **No tire-season email.**

## Milestone 12a decisions (owner-approved, 12–14 Dec 2026; ADR-026)

- **Split:** 12a = go live for the owner; 12b = email reminders, two-factor sign-in, performance and pilot findings (split again on 21 Dec 2026: 12b two-factor, 12c the rest).
- **Hosting:** OVHcloud VPS-1 (EU), Ubuntu 24.04, Docker Compose (**amended 21 Dec 2026:** VPS-1 was sold out; production runs on a netcup VPS 500 G12.5, 2 vCore, 4 GB RAM, 64 GB SSD, €9.90 a month including VAT, monthly contract — ADR-026 amendment); domain `mboard.ee` at zone.ee; images built in CI and pulled from public GHCR packages; the repository is public since 14 Dec 2026, so nothing secret is ever committed.
- **Email:** Resend, `MBoard <no-reply@mboard.ee>`, no tracking. **Captured-email retention (closed):** production never captures emails; the initial transfer deletes the development captures (they hold action URLs).
- **Backups (closes the retention row):** restic, encrypted, to Backblaze B2 (EU), daily; 7 daily, 4 weekly, 3 monthly; weekly `restic check` with a 5 % read subset; alerts through Healthchecks.io.
- **Data move:** the owner's real data moves to production with the backup tooling (the first restore drill); `mboard_dev` stays frozen afterwards.
- **Hosted BMW:** personal BMW mode allowed in production for the exact owner email only; the local copy never connects to BMW again; reconnecting on production is a separate owner action.
- **Friends' BMW (M13, recorded):** the owner decided on 14 Dec 2026 not to ask BMW for permission and accepts the risk; per-user client IDs, per-person enable, one-step disable. Until M13 the AGENTS.md friend prohibition stays.
- **No access log** in the reverse proxy; error logs only.

### Implementation interpretations (agent, pending review)

- The placeholder settings file is `infra/production.env.example` rather than `.env.production.example`: the coding agent's permission rules deny writing `.env*` files.
- Pull requests and `main` build the images without pushing in the CI job "Production stack" (always, not only when Docker files change); `images.yml` only publishes for `v*` tags.
- The backup scheduler is a Bash loop in the backup container (no host cron, no extra cron image). The database report of a backup comes from the same exported snapshot as its `pg_dump`.
- The smoke test runs the round trip with the app's own HTTP API and a local restic repository in throwaway `mboard_smoke_*` volumes, rather than on `mboard_test` (the dump/restore tools need a PostgreSQL 18 client and a separate cluster); the database helpers themselves are integration-tested on the guarded `mboard_test`.
- IPv4 only for now (no AAAA record), because Docker's userland proxy would hide IPv6 clients' addresses from the rate limits.
- Migration `0003` still creates the NOLOGIN role `mboard_test_worker` in production (applied migrations are never rewritten); it can't sign in.

### Deferred (recorded, not scheduled)

- IPv6 with real client addresses (Docker `ip6tables` or host networking for Caddy).
- A second, independent backup copy (another provider) and a monthly scheduled drill on the server.
- Image signing/provenance attestations for the GHCR images.

## Milestone 11b decisions (owner-approved, 11 Dec 2026)

See ADR-025 for the full record.

- **Purpose:** a potential buyer's in-depth, read-only look at the car's history and maintenance; occasionally a demo for friends or family.
- **One link = one vehicle**, named by the owner; anyone with the link can open it, so the UI recommends one link per person. Live data, no snapshot.
- **Expiry** 1 day, 7 days (default) or 30 days; no link without one; revoke at any time, with immediate effect.
- **Per-link choices:** summary always; VIN, factory specification, service history with notes, maintenance, modifications and wheels & tires on; costs, invoices and documents (with a personal-data warning) and photo places off; albums chosen per link (none by default).
- **VIN on by default** for guest links, overriding the general VIN opt-in: a car for sale shows its VIN publicly in its advert.
- **The BMW image is shown** on guest pages (closes the ADR-022 open point).
- **Never shared:** purchase price and acquisition details, fuel log, insurance and taxes/fees amounts, BMW connection/telemetry other than the odometer, account data, audit and record history, archived or other vehicles.
- **View count and last opened** are shown to the owner per link.
- **No editing of a link's choices:** to change what someone sees, create a new link and revoke the old one. Reason: a link that has been sent should never start showing more than it did; the database enforces it (the web role can only update revocation and views).
- **Interpretations (recorded with the implementation).** The acquisition date appears only as "Since …" in "Spent on the car" (costs on), the one acquisition detail the prompt itself asks for. Fuel, insurance and taxes & fees amounts are left out everywhere on the page, including a service event's or a modification's total. Expense-only and action-item attachments are never served. A link of an archived vehicle is "paused" ("Not working · the vehicle is archived"): it can be revoked, and removed once revoked or expired. Coverage is shown with the app's wording ("Covered by warranty"). Registration number, schedule notes, estimated costs, deadlines, fact sources, modification URLs and custom fields aren't shown. Free text is shown as recorded. HEAD doesn't count a view. While a client is rate-limited all its lookups are refused. The `/share` page answers a blocked client with `404`, because a page can't send `429`. There is no robots file to extend: `noindex` comes from headers and a meta tag. The agreed mockups for the dialog and the guest page weren't in the repository; the text of the prompt was followed.

### Deferred (recorded, not scheduled)

- Editing a link's choices — create a new link instead (see above).
- Links to several vehicles — one buyer, one car; several links do the same.
- A printable/PDF buyer report — the live page is the report for now; a PDF snapshot would go stale and spread without revocation.
- Guest comments or questions — read-only by design; the buyer contacts the owner directly.
- Per-guest identity or email-gated links — needs an email provider and guest accounts (M12 at the earliest); one link per person covers it today.
- Showing the fuel log, insurance or taxes — owner decision: not a buyer's business.
- Download-all for guests — files open one by one; a ZIP would make copying everything trivial.
- Live BMW data beyond the odometer — telemetry stays private.
- Analytics beyond the view counter — no tracking of guests.

## Milestone 11a decisions (owner-approved, 11 Dec 2026)

See ADR-024 for the full record.

- **Item 11 split.** M11a = Settings, export, deletion, administration and PWA basics; M11b = guest links. Email reminders and two-factor sign-in move to M12, because there is no email provider and no hosted worker yet. Account deletion and raising one user's quota wait for the friends beta. No Appearance section: dark, English, metric, EUR and Tallinn time stay fixed.
- **One page per Settings section**, Account first on desktop, a list on phones. Reason: the single page had become too long.
- **Change password** in Settings through Better Auth; other sessions are always signed out.
- **Export is one ZIP of everything**, no PDF report. Dependency `yazl@3.3.1`, pinned exactly: streaming, MIT, one dependency without dependencies of its own; `archiver` brings a much larger tree for the same result.
- **Permanent deletion for archived vehicles only**, after typing the model. Vehicles with BMW CarData history are refused for now. Database: a SECURITY DEFINER function instead of wider table grants.
- **App icon:** the three brand stripes on the app background; name "MBoard"; no service worker.
- **Interpretations (recorded with the implementation).** `DELETE /vehicles/{id}` now deletes permanently and archiving is `POST …/archive`; a third small function returns the latest migration, because the web role can't read the migrator's table; an archived vehicle with BMW history shows why it can't be deleted instead of a button that would fail; the garage image has a fixed 72 px height, because stored files have no recorded dimensions.

### Deferred (recorded, not scheduled)

- ~~Guest links — M11b~~ (built, ADR-025). ~~Worker and backup status — M12a~~ (built, ADR-026). ~~Two-factor sign-in — M12b~~ (built, ADR-027). Email reminders — M12c.
- Account deletion and per-user quotas — friends beta.
- Deleting vehicles with BMW history and their telemetry; a PDF report; changing the email address; offline use; restoring from an export.

## Milestone 10b decisions (owner-approved, 7 Dec 2026)

See ADR-023 for the full record.

- **Photos and albums only.** No video links. Reason: video metadata needs its own allowlist and fetch policy.
- **Gallery photos only.** The gallery shows photos uploaded to it; record attachments stay with their records, without cross-linking, and keep their own 250 MB quota. The gallery quota is 500 MB per owner, counting the full image and the thumbnail.
- **The Overview keeps the BMW image.** "Use my own photo" is not built.
- **Sort by date taken; dependency `exif-reader@2.0.3`, pinned exactly.** The newest stable version clearing the package-age policy (pnpm's one-day minimum release age; published 12 Dec 2025); MIT, no dependencies. Only `DateTimeOriginal`, else `DateTimeDigitized`, is read (camera wall time, stored without a time zone); before 1990 or more than a day ahead is ignored; never `DateTime`; GPS and all other fields are never read or kept.
- **Select mode** with Add to album, Remove from album and Delete; at most 100 photos per request.
- **Albums are references.** A photo can be in several albums; deleting an album never deletes photos.
- **iPhone.** JPEG/PNG/WebP accepted; HEIC refused with "HEIC photos aren't supported. Upload from your iPhone through the browser (it converts to JPEG), or export as JPEG."
- **Interpretations (recorded with the implementation).** New gallery error codes (`415 heic_unsupported`, `415 unsupported_type`, `413 gallery_quota_exceeded`) beside the unchanged attachment codes; unknown or foreign IDs in a body answer `400 invalid_photos` (a single-photo DELETE `404`), a cover outside the album `400 invalid_cover`; albums listed by name; a plausible `DateTimeDigitized` is used when `DateTimeOriginal` is implausible; a deep link loads whole pages through the photo; the thumbnail is encoded from the same decoded pixels as the full image; the usage line rounds down and reads "Less than 1 MB used" below 1 MB; the upload dialog refreshes the grid when it closes (not after every batch); the gallery quota has no test override.

### Follow-up decisions (owner UI test, 8 Dec 2026)

- **Viewer background.** A blurred, saturated, darkened copy of the photo's already-loaded thumbnail fills the image area behind the photo at every width instead of black bars (decorative, no new request, no server change).
- **Photo location, town name only.** ADR-023's "GPS is never read" becomes "GPS is read in memory only to derive the nearest town name; coordinates are never stored, logged or sent anywhere." The nearest town within 30 km from an offline GeoNames `cities1000` list (CC BY 4.0, attribution in `THIRD_PARTY_NOTICES.md` and the README) shipped as a committed, generated data asset (`scripts/generate-place-names.ts`; 1.9 MB gzipped, no npm dependency). Additive migration `0018` (`place_name`, `place_country_code`, both or neither). Shown in the viewer as "Tartu, Estonia" with a custom filled map pin under the title; not on tiles.
- **Interpretations.** City sections (`PPLX`) and historical/abandoned/destroyed places are left out of the list so photos are named after towns; the place list is committed gzipped because it is 4.6 MB uncompressed; the place is also returned by the upload and caption responses (the same photo view); screen readers hear "Location: …" before the place.
- **Out of scope:** map views, editing the place, editing the capture date (maybe later); M11 guest links will hide the place by default (built in M11b: "Photo places" is off unless chosen per link).

### Deferred (recorded, not scheduled)

- Video links (YouTube/Vimeo metadata).
- Record photos in the gallery, and gallery photos on records.
- "Use my own photo" as the vehicle image.
- Favourites, search and filters.
- The storage overview in Settings — built in M11a. Guest links to albums — built in M11b (albums chosen per link).
- Real iPhone testing — M12. HEIC decoding is not planned.

## Milestone 10a decisions (owner-approved, 6–7 Dec 2026)

See ADR-022 for the full record.

- **Item 10 split.** M10a = Factory Specification + the BMW vehicle image; M10b = Gallery (later, with "use my own photo" as the vehicle image). Reason: the factory page does not need the gallery's storage and quota design.
- **No factory-versus-current comparison.** The page shows the complete factory specification only; modifications stay on their own page (closes the item ADR-021 deferred). Reason: no part-to-option mapping exists and the comparison would duplicate the Modifications page.
- **Archive upload and hand entry.** The owner uploads the CarData archive XML (preview, then apply) and edits facts and option codes by hand. Reason: it is the owner's own data, and the preview shows what changes before anything is stored.
- **Dependency `fast-xml-parser@5.12.1`, pinned exactly.** The newest stable version clearing the package-age policy (pnpm's one-day minimum release age, as applied to `sharp` in M5b; published 13 Nov 2026). Reason: pure JavaScript, a built-in validator and switchable entity processing (off). Its seven small dependencies (`@nodable/entities`, `anynum`, `fast-xml-builder`, `is-unsafe`, `path-expression-matcher`, `strnum`, `xml-naming`) are all older than the policy minimum.
- **No live BMW request.** A live basicData + image fetch for connected vehicles comes later, before any friends beta.
- **Option names in BMW's wording, tidied.** 58 catalogue entries; BMW's original wording stays searchable; unknown codes read "Name not known" until named; a name override always wins.
- **Overview image mirrored, Factory page unmirrored.** CSS only; the stored file is unchanged; the backwards placeholder plate is accepted.
- **No colour swatch.** BMW gives no colour value; the paint is text only and no hex colour is ever invented.
- **Follow-up (owner UI test, 7 Dec 2026): hero image sizing.** The vehicle image's transparent margins are trimmed at import (alpha only, 1 px border; general uploads untouched); the Overview hero drops the paint line; both heroes size the car by its own aspect ratio in the free space beside the text (Overview ≤ 176 px, Factory ≤ 160 px) without adding card height, or above the text at 88 % width on narrow cards. Interpretation: the switch uses the card's content width (640 px container query) rather than the 640 px viewport, because with the sidebar the card is only about 420 px wide at a 768 px viewport.
- **Follow-up 2 (owner UI test, 7 Dec 2026): hero image position.** Side by side, both heroes split the free space the car leaves over 3:1 (left gap three times the right) instead of centring the car; the right gap is at least 16 px. Car size, vertical centring, mirroring and card heights are unchanged; stacked layouts are unchanged. Interpretation: where the free space is narrower than the full-height car plus 16 px (about a 1024 px viewport, where the car previously filled the space edge to edge), the 16 px floor wins and the car is up to 16 px narrower; no 3:1 split is possible there.

### Deferred (recorded, not scheduled)

- A live basicData/image fetch for connected vehicles — before a friends beta, with its own live-request authorization.
- The gallery and "use my own photo" as the vehicle image — M10b (the gallery is built; "use my own photo" was not chosen, ADR-023).
- A vehicle image in My Garage — built in M11a.
- ~~Showing the vehicle image on guest links~~ — closed in M11b: the image is shown (owner decision of 11 Dec 2026, ADR-025).
- A factory-versus-current comparison — dropped by the owner.

## Milestone 9 decisions (owner-approved, 6 Dec 2026)

See ADR-021 for the full record.

- **Track Days split out.** Track Days becomes a separate later milestone; nothing is built for it in M9 and M10–M12 keep their numbers. Reason: circuits, layouts, events, setups and optional timing are a separate domain with open questions (map assets, timing), and bundling them would delay modifications.
- **Fixed categories plus custom fields.** Exhaust, Suspension, Brakes, Intake and engine, Wheels and hubs, Exterior, Interior, Electronics and coding, Other. Reason: stable filtering and icons and no near-duplicate categories; up to 10 label/value custom fields carry the specifics.
- **One record per purchase; no expense splits.** An expense links to at most one modification and a modification's cost is the sum of its linked expenses. Reason: expense rows stay the only financial truth; nothing is typed twice or allocated.
- **Wheel sets and spacers stay in Wheels & Tires.** Hub-level changes are modifications, possibly without a linked cost. Reason: one source of truth for wheels, spacers and tire distance (ADR-018).
- **Photos and PDFs on modifications.** Reason: fitting photos, invoices and instructions belong with the part; the M5b attachments model is reused.
- **Any non-fuel expense can link to a modification.** Reason: purchases may be categorized as Modifications, Repairs or anything else; fuel is recorded through refuels and never belongs to a part. An expense belongs to a tire set or a modification, not both (database CHECK).
- **Planned modifications stay Maintenance tasks.** No wishlist, planned status or task-to-modification link. Reason: one place for things still to do.
- **Placeholder removed.** The Modifications placeholder is replaced by the real page; the Track Days placeholder names a separate later milestone.

### Deferred (recorded, not scheduled)

- Track Days (its own milestone).
- Planned modifications and a task-to-modification link — planned work stays a Maintenance task.
- Install/removal entries in History — History lists events and expenses; a modification's linked expenses already appear there.
- `replaced_by` and install/remove event links — a replacement is one record removed and another added; no current need for a structured chain.
- Expense splits across records — one expense per payment stays the rule.
- A Modifications card on Overview or Expenses, and "Modification: …" links on History rows — not needed for the first version.
- A factory-versus-current comparison — with M10 Factory Specification (later dropped by the owner in M10a, ADR-022).

## Milestone 8 decisions (owner-approved, 5 Dec 2026)

- **Scope.** A simple Expenses page built only from reliable data (ADR-020): year chips, Total spent with the current-year comparison, Average per month, expense count, category bars, biggest expenses, a per-year chart (All time) and the cost of ownership line (All time, with a purchase price). Route `/statistics-expenses` kept; title and navigation label "Expenses".
- **Deferred with reasons.** Mileage & Activity, monthly/yearly mileage, the daily heatmap, seasonal comparison, cost/km and fuel/km need steady daily odometer readings, which arrive only once the worker runs on a hosted server; depreciation/TCO needs a current-value guess; custom ranges, a monthly costs chart and an Overview costs card are not needed now.
- **Data rules.** All canonical expense rows including refuel-owned ones; previous-owner guard; `occurred_on` membership; "≈" for approximate amounts and date ranges crossing the period end; unknown amounts never €0; purchase price never counted as an expense. No migration; derived on the server page (no API route).
- **Test hygiene.** The unexplained 90 s / 120 s per-test limits in `wheels-tires.spec.ts` and `attachments.spec.ts` were measured and replaced (see `docs/TESTING.md`).

## Test infrastructure chore (4 Dec 2026, branch `chore/test-infrastructure`)

- **E2E timing and flakiness closed.** The intermittent `maintenance.spec.ts` and `history-provenance.spec.ts` failures recorded in M5d and M6 came from long flows running close to their 30 s and 5 s budgets on one shared `next dev` server, so anything that slowed it tipped them over: four local workers queuing on its single render thread, the compilation of each route on its first request, a throttled CPU; plus clicks on server-rendered controls before React hydrated them. Local E2E now runs two workers (CI one), the global setup warms every route, tests open and reload pages through a hydration-readiness helper, and the three genuinely long Maintenance flows have a documented 60 s per-test budget. No retries were added, the global timeouts are unchanged and no assertion was weakened. Evidence is in `docs/TESTING.md` and `docs/PROGRESS.md`.
- **Disk clean-up closed.** `pnpm clean` removes only an explicit allowlist of regenerable web output (`apps/web/.next`, `test-results`, `playwright-report`) inside the repository, refuses links and protected names, and never touches owner data, environment files, dependencies, Docker volumes or databases. Playwright keeps screenshots and traces on failure only; review screenshots are written only with `MBOARD_REVIEW_SCREENSHOTS=1`.
- **Hydration marker.** The root layout sets `data-hydrated="true"` on `<html>` after hydration (`HydrationMarker`), an invisible signal for tests; no UI or behaviour changes.
