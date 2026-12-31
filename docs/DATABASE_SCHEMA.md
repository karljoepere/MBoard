# Logical database schema (implement with Drizzle migrations)

The implemented Milestone 2–3 subset is executable through committed Drizzle migrations; later entities in this logical catalogue remain designs. All IDs UUID (or consistent opaque IDs), timestamps timestamptz UTC, local calendar dates date, money integer minor units with currency, km numeric/int based on source, liters decimal; no floats for money. Unknown null, provenance source + source reference + precision/estimate. Standard created_at/updated_at; soft archive where needed, deletion semantics in SECURITY. Tenant boundary `owner_id` on domain rows (account = tenant in MVP); vehicle-scoped FK `(owner_id, vehicle_id)` references vehicles composite unique; child cross-tenant references similarly composite. DB role separation and forced RLS protect implemented vehicle/BMW/telemetry rows; tests exercise actual app and worker roles. Admin role is not automatic read of content.

| Entity | Core fields / constraints |
|---|---|
| users/profile | auth user id, display name, role, locale, timezone; quotas; invite-only |
| invites | hashed token, intended email, expiry, consumed_at, inviter; atomic consume |
| vehicles | owner_id, required non-blank model, VIN optional private, registration/chassis/year/engine, fuel_type, preferred_grade, tank_liters, cover_asset_id, acquired_on, acquisition_km/price optional, archived_at; unique non-null VIN per owner |
| bmw_connections | owner_id, provider_mode, encrypted credential material, hashed external account identifier, status/stream status, per-token expiry, token_version, lease owner/expiry/generation, last error sanitized; one personal connection per owner |
| bmw_authorization_attempts | owner_id, connection/vehicle, encrypted device/verifier/user codes, fixed verification URL, poll interval/next poll, expiry/status; short-lived and never browser-readable except user code |
| bmw_vehicle_links | owner_id, vehicle_id, connection_id, external VIN, provider container id, enabled; unique link per vehicle |
| telemetry_raw | owner_id, vehicle_id, source, sanitized validated payload, received_at, fingerprint; retention bounded; never credentials |
| telemetry_samples | owner_id, vehicle_id, provider mode, descriptor, nullable source measured_at, received_at, exactly one bounded numeric/status/structured value for available/conflict samples, canonical/original units, source, dedup key; unavailable observations retain no fabricated source timestamp/value |
| telemetry_latest | vehicle_id+descriptor unique, sample_id, monotonic timestamp; older samples do not overwrite |
| telemetry_availability | owner_id+vehicle+descriptor, latest availability/reason timestamp; null/unavailable never erases last valid sample |
| sync_runs | owner/connection/vehicle, kind/status, requested/started/completed time, bounded attempts/next attempt/error; 90-day retention |
| odometer_readings | vehicle_id, km, measured_at, source, precision, review status (accepted, needs_review, rejected) with who and when; no silent rewrites |
| events | vehicle_id, event_type, title, occurred_on, occurred_at optional, odometer optional, precision, shop, notes, source, ownership_scope, status (draft/completed/quote), external source ref, idempotency key |
| event_work_items | event_id, description, maintenance_type_id optional, performed flag, part info, quantity, notes; multi-work visit |
| expenses | vehicle_id, event_id optional, occurred_on, category, amount_minor, currency, estimated flag, payer_scope, status (confirmed/quote/refunded), invoice_id optional; unique import id; signed adjustments explicit |
| expense_allocations | expense_id, category, amount_minor; optional split, sum equals parent; report parent OR allocations not both |
| maintenance_types | stable type key, title, default km/months, condition-based |
| maintenance_schedules | vehicle_id, type_id, interval_km/months nullable, last confirmed work_item_id or baseline, active, overrides, version |
| maintenance_cycles | schedule_id, service anchor, due date/km, revision; one active cycle, reminder dedup |
| action_items | vehicle_id, type issue/task, title, status, priority, due date, estimated cost, notes, linked event/modification optional, closed_at |
| wheel_sets (M6) | vehicle_id, brand/model, per-axle rim diameter/width/offset, per-axle spacers, archived_at; see the Milestone 6 section |
| tire_sets | vehicle_id, brand/model, type, F/R dimensions, current wheel set, distance before tracking (kind + km), archived_at; acquisition cost via expense (M6 as built below) |
| tire_usage_periods | vehicle_id, set_id, wheel snapshot, start/end date (exact or month) and km with precision; no overlap, one open period per vehicle (partial unique index), end >= start; transactional switch |
| refuels (M7) | vehicle_id, station_id, refuelled_at, grade, litres, total cents, expense_id (exactly one fuel expense); see the Milestone 7 section. Odometer, full tank, price and status are not stored (an odometer typed with a refuel is a row of `odometer_readings`, M12i) |
| fuel_stations (M7) | owner-level chain + location, unique per owner; see the Milestone 7 section |
| refuel_candidates | Deferred with BMW refuel candidates (ADR-019); not created |
| modifications (M9) | vehicle_id, name, fixed category, brand, part number, status installed/removed, fitted before ownership, installed/removed date (exact/month) and km (exact/approximate), original_part_kept nullable, http(s) URL, notes, custom_fields JSONB array [{label,value}] ≤ 10; cost only from linked expenses (`expenses.modification_id`); photos and PDFs through `modification_attachments`; see the Milestone 9 section. `replaced_by` and install/remove event links are dropped (ADR-021) |
| circuits | owner_id, canonical name, country, aliases, optional authorized map asset; track layouts separate |
| circuit_layouts | circuit_id, name, length optional, configuration identifier |
| track_days | vehicle_id, event_id, layout_id, date, start/end km, actual_track_km, optional lap count/best_ms, weather, conditions, setup_snapshot JSONB, notes |
| lap_times | track_day_id, optional lap number, time_ms, source; optional only if recorded |
| factory_spec | built in M10a as `factory_facts` (one row per known fact: key, value, code, raw value, source; see "Milestone 10a physical additions"); no modification overwrite |
| factory_options | built in M10a: vehicle_id, four-character code, optional name override, source; one row per code and vehicle (names and groups come from the domain catalogue) |
| assets | owner_id, kind photo/document/thumbnail, storage key random, MIME, bytes, sha256, created_at, processing status, private; no public disk paths (M5b implements record attachments as `attachments`; M10b keeps gallery photos separately in `gallery_photos` with the full image and thumbnail keys on one row; see below) |
| asset_links | asset_id and typed target FK (event, mod, tire set, track day, vehicle, album etc.), same owner checked; prefer explicit join tables over unconstrained polymorphic IDs |
| albums / album_items | built in M10b as `gallery_albums` (name, optional cover) and `gallery_album_photos` (references to gallery photos, no order column, no file duplication); see "Milestone 10b physical additions" |
| video_links | Deferred (ADR-023): no video links in M10b; not created. Never a video blob |
| guest_links | Built in M11b (`0020`, below): one vehicle, the SHA-256 of a high-entropy secret, one boolean per included section, expires_at (≤ 30 days), revoked_at, view count; album choices in `guest_link_albums` |
| notification_preferences | owner/vehicle scope, email enabled, near km/days, due/overdue, timezone |
| notification_outbox | owner_id, schedule/cycle, threshold kind, dedup key unique, status, attempts, next_attempt_at, provider id |
| jobs / sync_runs | scope, job key, status, lease, timestamps, retry; sanitized error, no tokens |
| fuel price tables | Dropped with the fuel price provider (ADR-019); not created |
| audit_log | actor, owner/vehicle, action, entity id, timestamp, safe change summary; exclude secrets/private file contents |

Indexes: owner/vehicle + date, type/status, source external IDs, job claim status/time, guest token hash, telemetry descriptor/time. Constraints for nonnegative amounts except refund adjustment, valid statuses, km >=0, liters >0, UTC normalization, reasonable limits. Use decimal/cent rounding rules. Costs and history one canonical write; link records instead of repeated copies. File deletion reference-aware; quota reservation transactional, release on failed processing. Test migrations on empty and upgrade DB. No real VIN in fixtures. Decide retention and account deletion before beta. Full SQL and repository contracts milestone 2 deliverables.

## Milestone 2 physical schema

Committed migrations in `packages/db/migrations` implement only:

- Better Auth `users`, `sessions`, `accounts`, and `verifications`, with database UUID defaults and the supported core columns;
- `user_profiles` (locale/timezone), server-owned `users.role`, and denied-by-default `users.application_access_enabled` admission state;
- `invitations` with normalized intended email, unique SHA-256 token hash, expiry/revocation/consumption pairs, and leased redemption reservation;
- `vehicles` with nullable unknown identity/acquisition fields, EUR cents, local acquisition date, archive timestamp, per-owner VIN uniqueness, and `(owner_id,id)` uniqueness;
- `selected_vehicle_preferences` with a composite FK back to the same owner/vehicle;
- append-only `odometer_readings` with kilometres, UTC measurement timestamp, source, precision, explicit review status, and an exact-submission uniqueness key;
- minimal safe `audit_records`, development-only email capture, and database-backed sensitive-endpoint rate-limit buckets.

The migration creates default profiles via trigger. It enables and forces RLS for vehicles, selections, and odometer readings using transaction-local `mboard.owner_id`; runtime roles are not table owners. No BMW, telemetry, expense, maintenance, file, guest, or future-module tables were added.

Migration `0001_complete_bucky.sql` is a forward compatibility fix discovered by integration testing: Better Auth PostgreSQL UUID mode delegates ID generation to database defaults, so UUID defaults were added to all four core auth tables.

Migration `0002_magical_bastion.sql` adds explicit application admission and exact odometer replay uniqueness without rewriting prior migrations. It backfills already reviewed local accounts as admitted, while future users default denied until invitation consumption or administrator bootstrap. It also revokes the original blanket runtime table DML and grants explicit privileges. RLS still covers only `vehicles`, `selected_vehicle_preferences`, and `odometer_readings`; the runtime can access server-only auth/invitation tables as required by Better Auth and application workflows. All three migrations were tested on an empty database and the upgrade migration was applied locally without deleting development data.

## Milestone 3 physical additions

Migrations `0003`–`0009` add the BMW connection, authorization, provider-mode link, durable REST budget, independent sync claim/stream lease, telemetry history/latest/availability, and expiring external-operation claim structures. Migration `0003` is the Milestone 3 vehicle-identity migration: it removes nickname, requires a non-blank model, and preserves existing vehicle IDs, owner relationships, model values and odometer history. Migrations `0008`–`0009` add nullable source timestamps, bounded status/CBS storage, claim-bound authorization linking, and durable refresh/container operation claims. Development application advanced from migration journal id 8 to 10 with aggregate counts unchanged at two users, one vehicle and one odometer reading.

## Milestone 5a physical additions

Forward migration `0010_m5a_maintenance_history` adds six owner-scoped tables and four enums (`expense_category`, `action_item_kind`, `action_item_status`, `action_item_priority`) without altering existing tables or applied migrations. It seeds no rows.

| Table | Key columns and constraints |
|---|---|
| `maintenance_custom_types` | `owner_id`, `name` (trimmed, 1–80); unique `(owner_id, lower(name))`; unique `(owner_id, id)` |
| `maintenance_schedules` | `(owner_id, vehicle_id)` → vehicles; exactly one of `catalogue_key` (CHECK against the thirteen built-in keys) or `custom_type_id` (`(owner_id, custom_type_id)` → custom types); `interval_km` 1–1,000,000 and/or `interval_months` 1–600 (at least one); `active`; `notes` ≤ 2000; user-entered `baseline_on` (date) / `baseline_km` ≥ 0; partial unique indexes give one active schedule per vehicle and catalogue key or custom type; unique `(owner_id, vehicle_id, id)` |
| `service_events` | completed events only; `(owner_id, vehicle_id)` → vehicles; `occurred_on` (local date ≥ 1900-01-01); `odometer_km` 0–9,999,999 nullable (event only, never odometer history); `performer` ≤ 120; `notes` ≤ 2000; unique `(owner_id, idempotency_key)`; unique `(owner_id, vehicle_id, id)` |
| `service_event_work_items` | `(owner_id, vehicle_id, event_id)` → events ON DELETE CASCADE; `position` 0–49 unique per event; `description` 1–300; optional `(owner_id, vehicle_id, schedule_id)` → schedules (same vehicle only); `performed` |
| `expenses` | `(owner_id, vehicle_id)` → vehicles; `occurred_on`; `category`; `amount_cents` 0–1,000,000,000 or null (unknown); `description` ≤ 200; optional `(owner_id, vehicle_id, event_id)` → events ON DELETE RESTRICT; unique `(owner_id, idempotency_key)` |
| `action_items` | `(owner_id, vehicle_id)` → vehicles; `kind`, `title` 1–160, `status`, `priority`, `deadline_on`, `estimated_cost_cents` (planning only, never an expense), `notes` ≤ 2000; optional `(owner_id, vehicle_id, resolved_by_event_id)` → events ON DELETE RESTRICT and only when completed; `(status = completed) = (completed_at is not null)`; unique `(owner_id, idempotency_key)` |

All six tables have forced RLS with the `mboard.owner_id` owner policy. Web runtime grants: custom types SELECT/INSERT; schedules SELECT/INSERT/UPDATE; events, expenses and action items SELECT/INSERT/UPDATE/DELETE; work items SELECT/INSERT/DELETE; USAGE on the four enums. Worker roles receive nothing (explicit REVOKE). Due status is computed on read; no schedule cycle, last-performed pointer or reminder state is stored. The logical `maintenance_types` default intervals, `maintenance_cycles`, expense allocations/status/estimates and event draft/quote status are intentionally not implemented in M5a.

## Milestone 5b physical additions

Forward migration `0011_m5b_attachments` adds four owner-scoped tables and two additive unique keys without altering applied migrations or existing rows. It seeds no rows.

| Table | Key columns and constraints |
|---|---|
| `attachments` | `(owner_id, vehicle_id)` → vehicles (RESTRICT); unique `storage_key` (CHECK: lowercase UUID); `display_name` 5–120 characters, trimmed, no control characters or slashes; `media_type` in (`application/pdf`, `image/webp`); `kind` `document`/`image` matching the media type; `byte_size` 1–20,971,520; `sha256` 64 lowercase hex; `created_at`; unique `(owner_id, vehicle_id, id)`; index on `owner_id` (quota sum). No `updated_at`: rows are immutable |
| `service_event_attachments` | primary key `(attachment_id, service_event_id)`; `(owner_id, vehicle_id, attachment_id)` → attachments and `(owner_id, vehicle_id, service_event_id)` → service_events, both RESTRICT; `created_at`; index `(owner_id, vehicle_id, service_event_id)` |
| `expense_attachments` | primary key `(attachment_id, expense_id)`; owner+vehicle FKs to attachments and expenses, RESTRICT; index on the target |
| `action_item_attachments` | primary key `(attachment_id, action_item_id)`; owner+vehicle FKs to attachments and action items, RESTRICT; index on the target |

`expenses` and `action_items` gain the unique keys `expenses_owner_vehicle_id_unique` and `action_items_owner_vehicle_id_unique` on `(owner_id, vehicle_id, id)`, which the composite link FKs need. They are created before the FKs in the same migration, and existing rows cannot violate them because `id` is already the primary key.

All four tables have forced RLS with the `mboard.owner_id` owner policy. Web runtime grants: SELECT, INSERT, DELETE on all four (no UPDATE). Worker roles receive nothing (explicit REVOKE). Deleting a record never cascades into links or files: the repositories remove links explicitly and delete files left without links only after confirmation. The file bytes live outside PostgreSQL in the private storage directory (ADR-016), which has no backup until M12. The logical `assets` catalogue's thumbnails and processing status are not implemented: processing is synchronous and the processed WebP is the preview.

## Milestone 5c physical additions

Forward migration `0012_m5c_history_provenance` adds four enums and columns to `service_events` and `expenses` without altering applied migrations or removing data (ADR-017). Existing rows keep every value. The new columns take their defaults, and existing events with an odometer value get `odometer_precision = 'exact'` (a hand-written backfill before the CHECK).

| Table | Added columns and constraints |
|---|---|
| enums | `service_event_ownership_scope` (`owner`, `previous_owner`), `record_precision` (`exact`, `approximate`), `service_event_coverage` (`none`, `warranty`, `insurance`), `record_source` (`app`, `invoice`, `bmw_service_report`, `bank_record`, `owner_record`) |
| `service_events` | `ownership_scope` NOT NULL DEFAULT `owner`; `occurred_on_latest` date null with CHECK `service_events_date_range_valid` (null or ≥ `occurred_on`); `odometer_precision` null with CHECK `service_events_odometer_precision_consistent` (`(odometer_km is null) = (odometer_precision is null)`); `coverage` NOT NULL DEFAULT `none`; `source` NOT NULL DEFAULT `app`; `source_reference` null with CHECK `service_events_source_reference_valid` (1–120 characters, trimmed, no control characters); unique `service_events_owner_vehicle_id_scope_unique (owner_id, vehicle_id, id, ownership_scope)` |
| `expenses` | `occurred_on_latest` (CHECK `expenses_date_range_valid`); `amount_precision` NOT NULL DEFAULT `exact` (CHECK `expenses_approximate_amount_known`: approximate requires a non-null amount); `source` NOT NULL DEFAULT `app`; `source_reference` (CHECK `expenses_source_reference_valid`); `event_ownership_scope` NOT NULL DEFAULT `owner` with CHECK `expenses_event_scope_owner` (always `owner`, never written by code) and FK `expenses_owner_event_scope_fk (owner_id, vehicle_id, event_id, event_ownership_scope) → service_events (owner_id, vehicle_id, id, ownership_scope)` |

The scope FK implements the integrity rule "an expense may not link to a previous-owner event, and an event cannot become previous-owner while expenses link to it" in the database for every role. With MATCH SIMPLE a standalone expense (`event_id` null) is not checked, and changing a referenced event's scope violates the FK. Sorting, filtering and due status use `occurred_on` (the earliest possible date). RLS and table grants are unchanged from M5a (forced owner policy; the web role keeps its grants and receives `USAGE` on the four new enums; worker roles are explicitly revoked on both tables). No new table, seed row or odometer reading is created. Import idempotency uses the existing `idempotency_key` columns with deterministic UUIDv5 values.

## Milestone 6 physical additions

Forward migration `0013_m6_wheels_tires` adds three enums, four owner-scoped tables, `expenses.tire_set_id` and their constraints without altering applied migrations or existing rows (ADR-018). It seeds no rows; existing expenses get a null tire set.

| Table | Key columns and constraints |
|---|---|
| enums | `tire_type` (`summer`, `winter_friction`, `winter_studded`, `all_season`, `track`, `other`), `tire_distance_kind` (`new`, `exact`, `approximate`, `unknown`), `tire_date_precision` (`exact`, `month`); km precision reuses `record_precision` |
| `wheel_sets` | `(owner_id, vehicle_id)` → vehicles; `brand`/`model` (trimmed, 1–60, at least one: `wheel_sets_name_required`); per axle `*_diameter_in` numeric(3,1) 10–30 in 0.5 steps, `*_width_in` 3–15 in 0.5 steps, `*_offset_mm` −100…150 (each nullable); `front_spacer_mm`/`rear_spacer_mm` 0–50, default 0 (= none); `notes` ≤ 2000; `idempotency_key` unique per owner; `archived_at`; unique `(owner_id, vehicle_id, id)` |
| `tire_sets` | `(owner_id, vehicle_id)` → vehicles; `brand`, `model` (1–60, trimmed); `type`; per axle `*_width_mm` 125–405 in steps of 5, `*_aspect_ratio` 20–95, `*_rim_in` 10–30 in 0.5 steps, `*_marking` (≤ 16 of `[0-9A-Za-z/() ]`, trimmed, nullable); `wheel_set_id` → `(owner_id, vehicle_id, wheel_set_id)` wheel_sets (RESTRICT, nullable); `distance_before_kind` + `distance_before_km` (CHECK `tire_sets_distance_before_consistent`: new ⇒ 0, exact/approximate ⇒ 0–9,999,999, unknown ⇒ null); `notes`; `idempotency_key` unique per owner; `archived_at`; partial unique index `tire_sets_current_wheels_unique (owner_id, vehicle_id, wheel_set_id) where archived_at is null and wheel_set_id is not null`; unique `(owner_id, vehicle_id, id)` |
| `tire_usage_periods` | `(owner_id, vehicle_id)` → vehicles; `(…, tire_set_id)` → tire_sets and `(…, wheel_set_id)` → wheel_sets (both RESTRICT, required); `start_on` + `start_precision`, `start_km` + `start_km_precision`; nullable `end_on` + `end_precision`, `end_km` + `end_km_precision` (null end = open); month dates must be the 1st; precision set exactly with km; km 0–9,999,999; `tire_usage_periods_date_order` (the end's latest possible day ≥ start) and `tire_usage_periods_km_order`; `idempotency_key` unique per owner; partial unique index `tire_usage_periods_one_open_per_vehicle (owner_id, vehicle_id) where end_on is null` |
| `tire_set_attachments` | primary key `(attachment_id, tire_set_id)`; owner+vehicle FKs to attachments and tire_sets, RESTRICT; index on the target |
| `expenses` | `tire_set_id` uuid null with `expenses_owner_tire_set_fk (owner_id, vehicle_id, tire_set_id)` → tire_sets (RESTRICT) and index `expenses_owner_tire_set_idx` |

All four tables have forced RLS with the `mboard.owner_id` owner policy. Web runtime grants: SELECT, INSERT, UPDATE, DELETE on wheel sets, tire sets and periods; SELECT, INSERT, DELETE on `tire_set_attachments`; USAGE on the three enums. Worker roles receive nothing (explicit REVOKE). Period overlap across rows is enforced by the repository under a per-vehicle advisory lock (no exclusion constraint: `btree_gist` is not installed).

## Milestone 7 physical additions

Forward migration `0014_m7_fuel_log` adds two enums, two owner-scoped tables and one unique constraint on `expenses`, without altering applied migrations or existing rows (ADR-019). It seeds no rows.

| Table | Key columns and constraints |
|---|---|
| enums | `fuel_chain` (`circle_k`, `neste`, `olerex`, `alexela`, `terminal`, `other`), `fuel_grade` (`98`, `95`, `diesel`) |
| `expenses` | unique `expenses_owner_vehicle_id_category_unique (owner_id, vehicle_id, id, category)`, the target of the refuel expense FK |
| `fuel_stations` | `owner_id` → users (RESTRICT); `chain`; `location` (CHECK `fuel_stations_location_valid`: 1–60 characters, trimmed with single spaces, no control characters); unique index `fuel_stations_owner_chain_location_unique (owner_id, chain, lower(location))`; unique `(owner_id, id)` |
| `refuels` | `(owner_id, vehicle_id)` → vehicles (`refuels_owner_vehicle_fk`); `(owner_id, station_id)` → fuel_stations (`refuels_owner_station_fk`, RESTRICT); `refuelled_at` timestamptz (≥ 1900, `refuels_time_plausible`); `grade`; `litres` numeric(5,2) in (0, 200] (`refuels_litres_valid`); `total_cents` 1–100,000 (`refuels_total_valid`); `expense_id` unique (`refuels_expense_unique`) with the constant `expense_category = 'fuel'` (`refuels_expense_category_fuel`) and `refuels_owner_expense_fk (owner_id, vehicle_id, expense_id, expense_category)` → expenses `(owner_id, vehicle_id, id, category)` RESTRICT, so the expense stays a fuel expense of the same vehicle and cannot be deleted alone (SQLSTATE 23001; a category change is 23503); `idempotency_key` unique per owner; unique `(owner_id, vehicle_id, id)`; indexes `refuels_owner_vehicle_time_idx` and `refuels_owner_station_idx` |

Both tables have forced RLS with the `mboard.owner_id` owner policy. Web runtime grants: USAGE on both enums; SELECT, INSERT, UPDATE on `fuel_stations` (no DELETE); SELECT, INSERT, UPDATE, DELETE on `refuels`. Worker roles receive nothing (explicit REVOKE). `refuel_candidates` and the fuel price tables of the logical schema are not created.

## Milestone 9 physical additions

Forward migration `0015_m9_modifications` adds two enums, two owner-scoped tables, `expenses.modification_id` and their constraints without altering applied migrations or existing rows (ADR-021). It seeds no rows; existing expenses get a null modification.

| Table | Key columns and constraints |
|---|---|
| enums | `modification_category` (`exhaust`, `suspension`, `brakes`, `intake_engine`, `wheels_hubs`, `exterior`, `interior`, `electronics_coding`, `other`), `modification_status` (`installed`, `removed`); date precision reuses `tire_date_precision` (`exact`, `month`) and km precision `record_precision` |
| `modifications` | `(owner_id, vehicle_id)` → vehicles (`modifications_owner_vehicle_fk`, RESTRICT); `name` 1–120, trimmed (`modifications_name_valid`); `category`; `brand`, `part_number` ≤ 80, trimmed, nullable; `url` nullable, ≤ 500 and `~* '^https?://[^[:space:]]+$'` (`modifications_url_valid`; Zod and the domain apply the stricter host rule); `notes` ≤ 2000; `status` default `installed`; `fitted_before_ownership` default false; `installed_on` + `installed_on_precision`, `installed_km` + `installed_km_precision`, and the same `removed_*` columns (each date and its precision set together, a month date the 1st, km 0–9,999,999 with precision: `modifications_installed_date_valid`, `…_installed_km_valid`, `…_removed_date_valid`, `…_removed_km_valid`); `modifications_removed_fields_only_when_removed`; `modifications_date_order` (the removal's latest possible day ≥ the installation date) and `modifications_km_order`; `original_part_kept` boolean nullable; `custom_fields` jsonb default `[]` (`modifications_custom_fields_valid`: an array of at most 10; labels, values and uniqueness are checked by Zod and the domain); `idempotency_key` unique per owner (`modifications_owner_idempotency_unique`); unique `(owner_id, vehicle_id, id)` |
| `modification_attachments` | primary key `(attachment_id, modification_id)`; owner+vehicle FKs to attachments and modifications (`modification_attachments_modification_fk`), RESTRICT; index `modification_attachments_target_idx` |
| `expenses` | `modification_id` uuid null with `expenses_owner_modification_fk (owner_id, vehicle_id, modification_id)` → modifications (RESTRICT) and index `expenses_owner_modification_idx`; CHECK `expenses_single_link` (`tire_set_id` or `modification_id` is null) and CHECK `expenses_modification_not_fuel` |

Both tables have forced RLS with the `mboard.owner_id` owner policy. Web runtime grants: USAGE on both enums; SELECT, INSERT, UPDATE, DELETE on `modifications`; SELECT, INSERT, DELETE on `modification_attachments`. Worker roles receive nothing (explicit REVOKE). The "fitted before ownership" rule (no installation after the acquisition) depends on the vehicle and is enforced by the domain service, not a CHECK. Deleting a modification with linked expenses or attachments is refused by the RESTRICT keys (SQLSTATE 23001) and earlier by the repository (`modification_in_use`).

## Milestone 10a physical additions

Forward migration `0016_m10a_factory_specification` adds three enums and three owner-scoped tables without altering applied migrations, existing rows or the `vehicles` table (ADR-022). It seeds no rows.

| Table | Key columns and constraints |
|---|---|
| enums | `factory_source` (`cardata_archive`, `air_report`, `owner`), `factory_fact_key` (`brand`, `model`, `series`, `type_code`, `body`, `doors`, `steering`, `head_unit`, `navigation`, `sunroof`, `engine`, `power_kw`, `transmission`, `drive`, `fuel`, `powertrain`, `paint`, `upholstery`, `production_date`, `plant`, `first_delivery_date`, `first_delivery_to`, `warranty_start`, `market_version`, `engine_number`, `transmission_number`, `custom`), `factory_attachment_role` (`vehicle_image`, `document`) |
| `factory_facts` | `(owner_id, vehicle_id)` → vehicles (`factory_facts_owner_vehicle_fk`, RESTRICT); `key`; `label` only and always for `custom`, 1–40, trimmed, no control characters (`factory_facts_label_valid`); `value` 1–120, trimmed (`factory_facts_value_valid`); `code` ≤ 10 (`factory_facts_code_valid`); `raw_value` ≤ 200 (`factory_facts_raw_value_valid`) and only with source `cardata_archive` (`factory_facts_raw_value_import_only`); `source`; timestamps; unique `(owner_id, vehicle_id, id)`; partial unique `factory_facts_standard_key_unique (owner_id, vehicle_id, key) where key <> 'custom'` and `factory_facts_custom_label_unique (owner_id, vehicle_id, lower(label)) where key = 'custom'`. Per-key value rules (dates, whole numbers) and the limit of 10 own fields are domain rules. |
| `factory_options` | `(owner_id, vehicle_id)` → vehicles (`factory_options_owner_vehicle_fk`, RESTRICT); `code` `~ '^[0-9A-Z]{4}$'` (`factory_options_code_valid`, stored upper-case); `name_override` null or 1–120, trimmed (`factory_options_name_override_valid`); `source`; timestamps; unique `(owner_id, vehicle_id, code)` |
| `factory_attachments` | primary key `(attachment_id, vehicle_id)` (`factory_attachments_pk`); `role`; owner+vehicle FKs to attachments (`factory_attachments_attachment_fk`) and vehicles (`factory_attachments_vehicle_fk`), RESTRICT; partial unique `factory_attachments_one_vehicle_image (owner_id, vehicle_id) where role = 'vehicle_image'`; index `factory_attachments_target_idx` |

All three tables have forced RLS with the `mboard.owner_id` owner policy. Web runtime grants: USAGE on the three enums; SELECT, INSERT, UPDATE, DELETE on `factory_facts` and `factory_options`; SELECT, INSERT, DELETE on `factory_attachments`. Worker roles receive nothing (explicit REVOKE). The attachments target kind `factory_specification` maps to role `document` (target id = vehicle id); the vehicle image is role `vehicle_image`, counted by the M5b last-link rules but not reachable through the attachments routes.

## Milestone 10b physical additions

Forward migration `0017_m10b_gallery` adds three owner-scoped tables without altering applied migrations, existing rows, `attachments` or the records quota (ADR-023). It seeds no rows.

| Table | Key columns and constraints |
|---|---|
| `gallery_photos` | `(owner_id, vehicle_id)` → vehicles (`gallery_photos_owner_vehicle_fk`, RESTRICT); `storage_key` and `thumbnail_storage_key`, random UUIDs, different, each unique (`gallery_photos_storage_keys_valid`, `gallery_photos_storage_key_unique`, `gallery_photos_thumbnail_storage_key_unique`); `byte_size` and `thumbnail_byte_size` 1–20 971 520 (`gallery_photos_byte_sizes_valid`); `sha256` of the full image, 64 lower-case hex (`gallery_photos_sha256_valid`); `width`, `height`, `thumbnail_width`, `thumbnail_height` > 0 (`gallery_photos_dimensions_valid`); `caption` null or 1–200, trimmed, no control characters (`gallery_photos_caption_valid`); `taken_local` `timestamp without time zone`, null or ≥ 1990-01-01 (`gallery_photos_taken_local_plausible`); timestamps; unique `(owner_id, vehicle_id, id)`; indexes `gallery_photos_owner_idx (owner_id)` and `gallery_photos_owner_vehicle_idx (owner_id, vehicle_id)` |
| `gallery_albums` | `(owner_id, vehicle_id)` → vehicles (`gallery_albums_owner_vehicle_fk`, RESTRICT); `name` 1–60, trimmed, no control characters (`gallery_albums_name_valid`); unique index `gallery_albums_owner_vehicle_name_unique (owner_id, vehicle_id, lower(name))`; `cover_photo_id` null or a photo linked to this album: `(owner_id, vehicle_id, id, cover_photo_id)` → `gallery_album_photos (owner_id, vehicle_id, album_id, photo_id)` (`gallery_albums_cover_in_album_fk`, NO ACTION, so the cover must be cleared before its link goes); timestamps; unique `(owner_id, vehicle_id, id)` |
| `gallery_album_photos` | primary key `(album_id, photo_id)` (`gallery_album_photos_pk`); `(owner_id, vehicle_id, album_id)` → albums (`gallery_album_photos_album_fk`) and `(owner_id, vehicle_id, photo_id)` → photos (`gallery_album_photos_photo_fk`), both ON DELETE CASCADE (link rows only), so a photo and its album always belong to the same vehicle; unique `(owner_id, vehicle_id, album_id, photo_id)` (the cover FK's target); index `gallery_album_photos_photo_idx (owner_id, vehicle_id, photo_id)`; `added_at` |

`taken_local` is the camera's wall-clock time from EXIF, stored without a time zone because EXIF gives none reliably; it is never converted. Ordering compares it with `created_at at time zone 'Europe/Tallinn'`.

All three tables have forced RLS with the `mboard.owner_id` owner policy. Web runtime grants: SELECT, INSERT, UPDATE, DELETE on `gallery_photos` and `gallery_albums`; SELECT, INSERT, DELETE on `gallery_album_photos`. Worker roles receive nothing (explicit REVOKE). Usage for the 500 MB gallery quota is the sum of `byte_size + thumbnail_byte_size` over the owner's photos. The guarded upgrade check applies `0000`–`0016`, seeds a vehicle, an attachment and a factory option, applies `0017` and verifies those rows and the `vehicles`/`attachments` columns are unchanged and the new tables are empty with their RLS, policies, constraints, indexes and no worker grant.

### Migration 0018 — photo location (M10b follow-up, 8 Dec 2026)

Forward migration `0018_m10b_photo_location` (additive; `0017` is unchanged and already applied to `mboard_dev` by the owner) adds two nullable `text` columns to `gallery_photos`:

| Column | Constraint |
|---|---|
| `place_name` | null or 1–100 characters, trimmed, no control characters (`gallery_photos_place_name_valid`) |
| `place_country_code` | null or `^[A-Z]{2}$` (`gallery_photos_place_country_code_valid`) |

`gallery_photos_place_complete` requires both null or both set. The town is derived from EXIF GPS at upload; the coordinates themselves are never stored (there is no coordinate column). Existing rows keep both null (no backfill: originals are not kept); no default, no table rewrite. Table-level grants and forced RLS cover the columns unchanged. The guarded upgrade check applies `0000`–`0017`, seeds a vehicle, a gallery photo with a capture time and caption, an album with that photo as its cover and the link, applies `0018` and verifies every existing value unchanged, the existing photo without a place, both columns nullable `text`, no coordinate-like column, the three CHECKs refusing a half-set place, a lower-case or three-letter code, an untrimmed, empty, 101-character or tab-containing name and accepting "Pärnu"/"EE", and forced RLS and the missing worker grant unchanged.

## Milestone 11a physical additions

Forward migration `0019_m11a_settings` (additive, ADR-024) adds three functions in `public` and nothing else: no table, column, constraint, policy, table grant or row changes. All are `SECURITY DEFINER`, owned by the migration owner, with `search_path = pg_catalog, public, pg_temp`, revoked from PUBLIC and the worker roles; EXECUTE for the web roles only.

| Function | Behaviour |
|---|---|
| `delete_archived_vehicle(p_vehicle_id uuid) RETURNS jsonb` | Deletes one archived vehicle of the owner in `mboard.owner_id` and every row that belongs to it, in dependency order; returns `{ storageKeys, deleted: { <kind>: count } }`. Refuses with SQLSTATE `MB401` (no owner context), `MB404` (not this owner's vehicle), `MB409` (not archived), `MB423` (BMW history). A table that references `vehicles` and is not covered makes its RESTRICT key fail the call. `audit_records` is kept. |
| `storage_usage_by_owner() RETURNS TABLE (owner_id, document_bytes, gallery_bytes)` | Stored bytes per user, sums only. RLS is forced for the table owner too, so it reads each owner inside that owner's context and then restores the caller's. |
| `latest_applied_migration() RETURNS bigint` | The newest applied migration's journal time. |

A new table that belongs to a vehicle must be added to `delete_archived_vehicle` in its own migration; `settings.integration.test.ts` finds it from `pg_catalog`.

## Milestone 11b physical additions

Forward migration `0020_m11b_guest_links` (additive, ADR-025): two tables, one new function and `delete_archived_vehicle` replaced. No existing table, column, constraint, policy, grant or row changes.

| Table | Columns and constraints |
|---|---|
| `guest_links` | `id`, `owner_id`, `vehicle_id` (composite FK to `vehicles (owner_id, id)`, RESTRICT), `name` (1–60, trimmed, no control characters), `token_hash` (`^[0-9a-f]{64}$`, UNIQUE; the secret itself is never stored), `include_vin`, `include_factory`, `include_history`, `include_maintenance`, `include_modifications`, `include_wheels_tires`, `include_costs`, `include_documents`, `include_photo_places` (boolean NOT NULL, no SQL default: the API sets every one), `expires_at` (after `created_at`, at most `created_at` + 720 h 5 min), `revoked_at`, `view_count` (≥ 0, default 0), `last_viewed_at`, `created_by_user_id` (FK `users`, RESTRICT), `created_at`, `updated_at`. UNIQUE (`owner_id`, `vehicle_id`, `id`); index (`owner_id`, `created_at`). |
| `guest_link_albums` | `owner_id`, `vehicle_id`, `guest_link_id`, `album_id`; PK (`guest_link_id`, `album_id`); composite FKs (`owner_id`, `vehicle_id`, `guest_link_id`) → `guest_links` and (`owner_id`, `vehicle_id`, `album_id`) → `gallery_albums`, both ON DELETE CASCADE, so an album of another vehicle can't be linked and deleting an album or a link removes only these rows. Index (`owner_id`, `vehicle_id`, `album_id`). |

Both tables: forced RLS with the owner policy; the web roles get SELECT, INSERT and DELETE, and UPDATE only of `revoked_at`, `view_count`, `last_viewed_at` and `updated_at` (a link's name, choices and expiry never change); the worker roles get nothing.

| Function | Behaviour |
|---|---|
| `resolve_guest_link(p_token_hash text) RETURNS TABLE (link_id, owner_id, vehicle_id, expires_at, include_vin … include_photo_places)` | New. The link with this hash if it isn't revoked or expired and its vehicle isn't archived; otherwise no row, whichever the reason. Visits every owner's context (RLS is forced for the table owner too) and restores the caller's `mboard.owner_id`; changes no row. |
| `delete_archived_vehicle(uuid)` | Replaced (`CREATE OR REPLACE`, the whole `0019` body): additionally deletes the vehicle's `guest_link_albums` and `guest_links` after the attachments and before the gallery, and reports `deleted.guestLinks`. |

Both have the `0019` hardening: `SECURITY DEFINER`, owned by the migration owner, `search_path = pg_catalog, public, pg_temp`, qualified names, revoked from PUBLIC and the worker roles, EXECUTE for the web roles only. The `pg_catalog` FK-coverage test in `settings.integration.test.ts` now finds `guest_links` and `guest_link_albums`; its full-vehicle fixture has a guest link with an album.

The guarded upgrade check applies `0000`–`0019`, seeds a user, a vehicle, an album and an expense, applies `0020` and verifies the rows unchanged and every existing table, column, policy and grant unchanged; forced RLS and one policy on both new tables; the exact web grants, the four updatable columns and no worker or PUBLIC grant; exactly the four expected `SECURITY DEFINER` functions, all hardened, executable by the web roles only; and the expiry CHECK (a 720-hour link is accepted, a 721-hour one and one that ends before it starts are refused). `resolve_guest_link`'s results and privileges are tested in `guest-links.integration.test.ts`.

## Milestone 12a physical additions (migration `0021_m12a_operations_status`)

Additive; changes no existing row. Reviewed on the pushed SHA before the owner applies it to `mboard_dev` (production gets it from `scripts/deploy.sh`).

- **`operations_status`** — one row per component, both seeded by the migration (every writer only updates): `component` text PK (`worker` or `backup`), `last_seen_at`, `last_success_at`, `last_failure_at` (timestamptz), `failure_code` (null or `^[a-z][a-z0-9_]{0,47}$`), `backup_bytes` bigint (backup row only, ≥ 0), `version` (worker row only, `^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$`), `updated_at`. No owner data, so no RLS; access by grants only: `REVOKE ALL … FROM PUBLIC`, SELECT for `mboard_app`/`mboard_test_app`, nothing for the worker roles.
- **`record_worker_heartbeat(p_version text)`** — SECURITY DEFINER, `SET search_path = pg_catalog, public, pg_temp`, updates only the worker row's `last_seen_at`, `version` and `updated_at`. EXECUTE only for `mboard_worker`/`mboard_test_worker`; revoked from PUBLIC and the web roles.
- The backup job writes the backup row as the migration owner. The worker's heartbeat sends `null` for a version that doesn't match the pattern.
- Guarded upgrade check `0020 → current` (`packages/db/src/cli/test-upgrade-migration.ts`): existing rows, tables, columns, policies and grants unchanged; two empty seeded rows; no RLS; web SELECT only; exactly five hardened SECURITY DEFINER functions; the CHECKs refuse free-text codes, bytes on the worker row, a malformed version and an unknown component (23514). The M11b check now verifies `0019 → 0020` only.

## Milestone 12b physical additions (migration `0022_m12b_two_factor`)

Additive; changes no existing row. Reviewed on the pushed SHA before the owner applies it to `mboard_dev` (production gets it from `scripts/deploy.sh`, after the deploy's backup).

- **`users.two_factor_enabled`** boolean NOT NULL DEFAULT false — Better Auth's two-factor flag (ADR-027). Every existing account starts off and signs in as before.
- **`two_factors`** — Better Auth's two-factor table (model `twoFactor`, plural): `id` uuid PK (database default), `user_id` (FK `users` ON DELETE CASCADE, UNIQUE `two_factors_user_id_unique`), `secret` and `backup_codes` (text NOT NULL, both encrypted by Better Auth with a key derived from `BETTER_AUTH_SECRET`), `verified` boolean NOT NULL DEFAULT false (set by the first code), `failed_verification_count` integer NOT NULL DEFAULT 0 (CHECK `two_factors_failed_verification_count_nonnegative` ≥ 0), `locked_until` timestamptz, `created_at`. No `updated_at`: the plugin would never set it.
- **No RLS** (like `users`, `sessions`, `accounts` and `verifications`): access by grants only. `REVOKE ALL … FROM PUBLIC`; SELECT, INSERT, UPDATE, DELETE for `mboard_app`/`mboard_test_app`; explicit REVOKE for `mboard_worker`/`mboard_test_worker`. The data export doesn't read it.
- **`verifications` rows of the plugin** (no schema change): remembered devices `trust-device-<random>` (value = user id, 30 days), pending code steps `2fa-<random>` (value = user id, 10 minutes) and their attempt counters `2fa-attempts-2fa-<random>`.
- `users` is a checksum table of the backup report, so a backup taken on `0021` and restored compares its own report before migrating; `0022` then only adds the column (false) and the empty table.
- `purge-after-transfer` also deletes every `two_factors` row and sets every flag to false; `mboard-ops reset-two-factor <email>` does the same for one account (with its sessions and plugin `verifications` rows).
- Guarded upgrade check `0021 → current`: existing rows (users, accounts, sessions, a vehicle), tables, columns, policies and grants unchanged; every account off with no secret; the column NOT NULL DEFAULT false; `two_factors` without RLS, web-only grants, worker unable to read; one row per user; negative counts refused; cascade on user delete. The M12a check now verifies `0020 → 0021` only.

## Milestone 12d physical additions (migration `0023_m12d_reminders`)

Additive; changes no existing row, policy or grant. Reviewed on the pushed SHA before the owner applies it to `mboard_dev` (production gets it from `scripts/deploy.sh`, after the deploy's backup). Design: ADR-028.

- **`reminder_preferences`** — one row per user who changed a switch: `owner_id` PK, `maintenance`, `deadlines`, `bmw` (boolean NOT NULL DEFAULT true), each with a `*_changed_at`. No row means all on.
- **`reminder_digests`** — one row per user and day: `digest_on` (Tallinn date), `status` (`claimed`, `sent`, `failed`, `uncertain`, `nothing`), `attempts` (1–6), `claim_token`, `claim_expires_at`, `delivery_key`, `next_attempt_at`, a bounded `failure_code`. UNIQUE (`owner_id`, `digest_on`). No recipient and no message text.
- **`reminder_records`** — what was sent: kind, subject id, cycle key, vehicle and day. UNIQUE on owner, kind, subject and cycle key. A record without `digest_id` was never emailed: it marks what was triggered while its type was off.
- **`operations_status`** accepts the component `reminders` and has `emails_sent` (last run).
- **`development_emails.body_text`** (nullable) — the plain text of a captured email, development and test only.
- **RLS** enabled and forced on the three reminder tables, with the owner policy. Web: SELECT, INSERT and UPDATE on preferences; SELECT on records and INSERT without `digest_id`; EXECUTE on `reminder_facts()`. Worker: EXECUTE on `claim_reminder_digest`, `record_reminder_digest`, `finish_reminder_digest` and `record_reminder_run` (`SECURITY DEFINER`, hardened as in `0019`), and INSERT on `development_emails`. PUBLIC: nothing.
- **`delete_archived_vehicle`** also deletes the vehicle's reminder records.
- Export: preferences yes (`data/reminder-preferences.json`); digests and records no.

## Milestone 12f physical additions (migration `0024_m12f_bmw_reliability`)

Additive; changes no existing row, policy or grant. Reviewed on the pushed SHA before the owner applies it to `mboard_dev` (production gets it from `scripts/deploy.sh`, after the deploy's backup). Design: ADR-030.

- **`bmw_connections`** gets three nullable times. NULL means "not known", which is also what every existing row has:
  - `last_stream_disconnected_at` — when the stream last closed; `acquireLease` keeps BMW's 65 seconds from it, also across restarts.
  - `status_changed_at` — when the state last changed. `updated_at` can't tell, because it moves with every lease renewal. The reminder and the data alarm fall back to `updated_at` (for `ready`: `created_at`).
  - `token_refresh_failing_since` — since when renewing the tokens has failed; NULL again after a success.
- **`reminder_records.kind`** also accepts `bmw_sign_in_unfinished` and `bmw_sign_in_unfinished_followup`.
- **`reminder_facts()`** is replaced by a version that also returns a connection in `authorization_pending` or `mapping_required` for more than an hour. Rights and grants are unchanged.
- **`operations_status`** accepts the component `data_alarm`, with one row added. Its `failure_code` may hold up to six codes separated by commas.
- **`data_alarm_facts(timestamptz)`** and **`record_data_alarm(timestamptz, text)`** — `SECURITY DEFINER`, hardened as in `0019`; EXECUTE for the worker roles only. The first returns states and times without an ID, owner, VIN or token.
- No new table, so `delete_archived_vehicle` and the export stay as they are.

## Milestone 12g functions (migration `0025_m12g_auth_security`)

Additive: no table, row, policy or existing grant changes. Reviewed on the pushed SHA before the owner applies it to `mboard_dev` (production gets it from `scripts/deploy.sh`, after the deploy's backup). Design: ADR-031.

- **`delete_expired_rate_limits(p_limit integer) RETURNS integer`** — new. Deletes at most `p_limit` (never more than 5,000) rows of `endpoint_rate_limits` whose `expires_at` has passed, skips rows that are locked, and returns their number. EXECUTE for the worker roles only. The web roles still have no DELETE on the table.
- **`resolve_guest_link(text)`** — replaced by the whole `0020` body with one more condition: the owner has `application_access_enabled` and a verified address. Rights and grants are unchanged.

Both have the `0019` hardening: `SECURITY DEFINER`, owned by the migration owner, a fixed `search_path`, qualified names, nothing for PUBLIC. The guarded upgrade check applies `0000`–`0024`, seeds an owner with a guest link and rate-limit rows, applies `0025` and verifies both functions, their rights and that nothing else changed.

`endpoint_rate_limits` keeps its columns. Since M12g a window is stored as up to thirteen rows of one twelfth each (`window_started_at`), and a request counts the rows of the last window.

## Milestone 12h physical additions (migration `0026_m12h_odometer_review`)

Additive; every reading keeps its status. Reviewed on the pushed SHA before the owner applies it to `mboard_dev` (production gets it from `scripts/deploy.sh`, after the deploy's backup). Design: ADR-032.

- `odometer_review_status` has the new value `rejected`.
- `odometer_readings`: `rejected_at` (UTC) and `rejected_by_user_id` → `users` (RESTRICT), both null for every other status (`odometer_rejected_consistent`). The CHECK compares the status as text, because PostgreSQL can't use a new enum value in the transaction that adds it.
- **Grant:** the web roles may update `review_status`, `rejected_at` and `rejected_by_user_id` and no other column. Forced RLS with the owner policy is unchanged. The worker roles have no UPDATE; nobody but the migration owner has DELETE.
- `delete_archived_vehicle` needs no change: it deletes a vehicle's readings whatever their status. The export has the status and `rejectedAt`.

The guarded upgrade check applies `0000`–`0025`, seeds readings of both statuses, applies `0026` and verifies that rows, policies and all other grants are unchanged.

## Milestone 12i physical additions (migration `0027_m12i_vehicle_image_source`)

Additive. Reviewed on the pushed SHA before the owner applies it to `mboard_dev` (production gets it from `scripts/deploy.sh`, after the deploy's backup). Design: ADR-033.

- `factory_attachments.image_source` (`factory_source`, nullable): where a vehicle image came from. `factory_attachments_image_source_valid` allows a value only for the role `vehicle_image`, and only `cardata_archive` or `owner`.
- Every existing vehicle image gets `cardata_archive`. New ones always have a value. An empty value on a vehicle image is read as `cardata_archive`: only a version before `0027` writes one, after a rollback.
- Forced RLS, the owner policy and the grants of the table are unchanged: the web roles may read, add and delete rows but not update them, and the worker roles have nothing.
- `delete_archived_vehicle` needs no change: it deletes the rows. The export has `imageSource`.

The guarded upgrade check applies `0000`–`0026`, seeds the pictures and documents of two owners, applies `0027` and verifies the values, that nothing else changed, and what the CHECK refuses.

Neither the odometer on a refuel nor fitting tires onto the wheels on the car needed a schema change.

CI also runs `drizzle-kit generate` and fails if `schema.ts` and the migrations differ.
