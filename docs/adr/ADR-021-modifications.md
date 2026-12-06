# ADR-021 — Modifications: one record per part, costs from linked expenses

Date: 2026-12-06
Status: Accepted with the Milestone 9 implementation (owner decisions of 6 Dec 2026); pending owner review

## Context

ROADMAP item 9 combined Modifications and Track Days. UI_SPECIFICATION §07 described an installed/removed list with structured and custom fields, costs, part numbers, links, an "original part retained" flag, documents and photos, and install/removal/replacement history. DATABASE_SCHEMA catalogued `modifications` with `replaced_by` and install/remove event links. On 6 December 2026 the owner settled the open points before implementation.

## Decisions

1. **Track Days is a separate, later milestone.** Nothing is built for track days in M9, and M10–M12 are not renumbered. Track days are a separate domain (circuits and layouts, events, setups, optional lap times) with their own open questions (circuit assets, timing). Bundling them would delay modifications without sharing much code.
2. **A fixed category list, with custom fields for detail.** Exhaust, Suspension, Brakes, Intake and engine, Wheels and hubs, Exterior, Interior, Electronics and coding, Other (a PostgreSQL enum). A fixed list gives stable filtering and icons and stops near-duplicate categories from appearing. Up to 10 label/value custom fields per record carry the specifics (spring rates, coding changes, tune versions).
3. **One record per purchase, no expense splits.** An expense row links to at most one modification, and a modification's cost is the sum of its linked expense rows. Expense rows stay the only financial truth: no amount is typed on a modification and no row is divided between records.
4. **Wheel sets and spacers stay in Wheels & Tires.** Distance follows tire sets and spacers are already part of the wheel set (ADR-018), so duplicating them as modifications would create two sources of truth. Hub-level changes (for example wheel studs or hub-centric rings) are modifications in "Wheels and hubs", possibly without a linked cost.
5. **Photos and PDFs on modifications.** Fitting photos, invoices and instructions use the M5b attachments model through a `modification_attachments` join table. Unlike tire-set photos, they are not image-only.
6. **Any non-fuel expense can link to a modification.** A purchase may be categorized Modifications, Repairs, Wheels & Tires or anything else. Fuel is recorded through refuels (ADR-019) and never belongs to a part. An expense belongs to a tire set or a modification, not both.
7. **Planned modifications stay Maintenance tasks** (action items). There is no wishlist, no "planned" status and no task-to-modification link, so there is one place for things still to do.
8. **The placeholder page is replaced** by the real page; the Track Days placeholder now names a separate later milestone.

## Implementation

- **Data (migration `0015_m9_modifications`, additive):**
  - `modifications`: owner and vehicle via a composite FK (RESTRICT); name 1–120 characters, trimmed; the category enum; optional brand and part number (≤ 80); an http(s) link (≤ 500, a scheme CHECK plus the stricter domain/Zod rule); notes (≤ 2000); status `installed|removed`; `fitted_before_ownership`; installed and removed points, each with an optional date (exact or month, stored as the month's first day, reusing `tire_date_precision`) and an optional km (with `record_precision`).
  - Also on `modifications`: removal fields only on a removed record; removed date not before the installed date (month-aware) and removed km not below installed km; `original_part_kept` (nullable); `custom_fields` JSONB (an array of at most 10 entries in the database, with the label/value rules in Zod and the domain); an idempotency key unique per owner.
  - `modification_attachments` follows the M5b join-table pattern.
  - `expenses.modification_id` has a composite FK (RESTRICT) and an index, plus two CHECKs: `expenses_single_link` (not both a tire set and a modification) and `expenses_modification_not_fuel`.
  - Both tables have forced RLS, web grants only (link rows insert/delete only) and the worker revoked. Existing rows are unchanged.
- **Rules (pure, `packages/domain/src/modifications.ts`):**
  - Cost derives from linked expenses: "≈" if any amount is approximate, and unknown amounts are counted ("1 amount unknown"), never €0. Without expenses the cost reads "Came with the car" (fitted before ownership) or "No linked expenses".
  - Delete only without linked expenses and files (409 `modification_in_use`); otherwise the UI offers "Mark as removed" (optional date, km and note, appended to the notes). Setting a removed record back to Installed clears the removal fields.
  - "Fitted before I bought it" refuses an installed date or km after the vehicle's acquisition.
  - Ordering: installed records newest installed date first, then undated, then fitted before ownership; removed records newest removal first.
  - Link validation runs in the repository after the existing `refuel_owned` check, so refuel expenses keep 409. A foreign or other-vehicle modification, or a fuel expense with a modification, gives 400 `invalid_modification`; a tire set plus a modification gives 400 `expense_link_conflict`.
- **API:** `GET/POST /api/v1/vehicles/{vehicleId}/modifications` and `PATCH/DELETE …/modifications/{modificationId}`. Marking as removed and reinstalling are PATCH edits, so there are no extra routes. Expenses accept `modificationId`, and attachments accept the target kind `modification`.
- **UI:** `/modifications` has Installed/Removed/All chips, compact rows with category icons and the derived cost, a `?mod=<id>` detail and an add/edit dialog. The expense form's More details has a "Modification" select (hidden for Fuel), and choosing it clears the tire set and vice versa.

## Deferred (recorded, not scheduled)

- Track Days (its own milestone).
- Planned modifications and a task-to-modification link (decision 7).
- Install/removal entries in History: History lists service events and expenses only, and a modification's linked expenses already appear there.
- `replaced_by` and install/remove event links: a replacement is recorded as one record removed and another added, with notes. A structured chain has no current owner need.
- Expense splits across records (decision 3).
- A Modifications card on Overview or Expenses, and "Modification: …" links on History rows.
- A comparison of factory and current equipment (with M10 Factory Specification).

## Consequences

- Each modification's cost is reproducible from canonical expense rows. Removing a link or deleting an expense changes the cost without any stored total to repair.
- A record with history (linked expenses or files) can't be deleted by accident. Removal keeps it, its costs and its files.
- The expense form now offers two optional links. The database guarantees at most one link and never a fuel expense on a modification, whatever the client sends.
