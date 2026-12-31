# ADR-019 — Fuel log: refuels, stations and their expenses

Date: 2026-12-05
Status: Accepted with the Milestone 7 implementation (owner review decisions of 5 Dec 2026 applied)

## Context

The original Milestone 7 scope combined a manual refuel log with BMW refuel candidates and deduplication, full-to-full consumption, fuel cost per km, a Fuel Prices tab fed by a public price adapter, and original chain logos. On 5 December 2026 the owner reduced it to a simple manual fuel log with spending statistics:

- **Fuel prices are dropped.** Liitrihind.ee prices are user-reported; on 4 December 2026 there was no fresh 98 price anywhere in Estonia, there is no data licence, prices differ by up to 35 cents between stations and change several times a day, and no chain offers a feed we may use. A price tab would show stale or wrong numbers.
- **Deferred:** automatic BMW refuel candidates (`refuel_candidates`); consumption (l/100 km), full-to-full, fuel €/km, and the odometer and full-tank fields they need; the Overview fuel summary card (the existing BMW Fuel primary card is unchanged); receipt attachments on refuels.
- **Dropped:** original chain logos. Chains get coloured initial badges instead, so no logo rights are needed.

## Decision

- **Two owner-scoped tables (migration `0014`, additive).** `fuel_stations` (chain enum `circle_k`, `neste`, `olerex`, `alexela`, `terminal`, `other`; a required location, trimmed and single-spaced, at most 60 characters, no control characters; unique per owner on chain + `lower(location)`) and `refuels` (owner, vehicle, station, `refuelled_at` UTC, grade enum `98`/`95`/`diesel`, litres `numeric(5,2)` in (0, 200], total paid in EUR cents 1–100,000, the linked expense, an idempotency key). Composite owner + vehicle and owner + station foreign keys, forced RLS with the owner policy, web runtime grants only (no DELETE on stations), worker roles revoked.
- **Stations are implicit.** A new chain + location creates the station when the refuel is saved; an existing chain + location (case- and whitespace-insensitive) is reused under an advisory lock. Stations belong to the owner, not a vehicle, and can be renamed (chain and location); a rename applies to every refuel and refuses a name another station has (`409 station_exists`). M7 has no station delete.
- **Each refuel owns exactly one fuel expense.** Create, edit and delete write the refuel and its `fuel` expense in the same transaction (amount = total paid, `occurred_on` = the refuel's Europe/Tallinn date, description "Circle K Kvissentali, 98, 45.32 L"). The database enforces it: `refuels.expense_category` is the constant `'fuel'` and the composite FK `(owner_id, vehicle_id, expense_id, expense_category)` → `expenses (owner_id, vehicle_id, id, category)` (RESTRICT) keeps the expense a fuel expense of the same vehicle and refuses deleting it on its own. The generic expense API and UI refuse to edit or delete a refuel-owned expense (`409 refuel_owned`); attachments cannot target it. Standalone fuel expenses recorded before M7 keep working.
- **Refuels stay out of History, Overview Recent history and Maintenance.** The maintenance repository's expense listing excludes refuel-owned expenses, so the History timeline, its filters and cost summaries, Overview Recent history and `GET …/expenses` never show them. They remain canonical expense rows; Milestone 8 must read them through the fuel repository (or an equivalent owner-scoped read) when it totals costs.
- **Derived values only.** Price per litre = total cents ÷ centilitres (cents per centilitre = € per litre), rounded half-up to thousandths and shown as "€1.789/L"; it is never stored. Averages are weighted (Σ total ÷ Σ litres). Monthly spending groups by Europe/Tallinn month (DST-safe) and holds only months with refuels; the chart keeps a continuous month axis from the first to the last of them, but a month without refuels has no bar, no value and no table row (owner decision, 5 Dec 2026: an untracked month is not a €0 month).
- **Grades by fuel type.** Gasoline and hybrid offer 98 and 95 (default the vehicle's preferred grade when it names 95, else 98); diesel offers Diesel only; electric, other and unset fuel types record no refuels and the page and quick action say why. The repository re-checks the grade against the vehicle under a share lock.
- **"Fuel" leaves the generic expense picker (M7 follow-up, owner decision 5 Dec 2026).** Fuel spending is recorded through refuels, so the Add/Edit expense category picker no longer offers "Fuel" for new expenses or other categories; editing an existing standalone fuel expense still shows its category. History's category filter lists "Fuel" only when the vehicle has standalone (non-refuel) fuel expenses or it is the active filter. The `expense_category` enum, the API validation and the history import are unchanged, so existing standalone fuel expenses and imports stay valid.
- **Charts with Recharts 3.11.3** (the stack's chart library, pinned exactly): monthly spending bars and the price per refuel by grade, each only when meaningful (at least two months / two refuels), never with placeholders or synthetic points, each with a "Show as table" text alternative.
- **Navigation.** The route `/fuel-consumption` is kept; the page title and the navigation label are "Fuel" (owner decision after review, 5 Dec 2026).

## Consequences

- No external fuel-price provider, scraping or logo assets; the "Fuel price provider / logo rights" verification item is closed.
- Consumption and €/km later need odometer and full-tank data on refuels: an additive migration and new rules then, not a change to M7 rows.
- BMW refuel candidates, if revived, must attach evidence to these refuels without creating second expenses.
- Milestone 8 cost totals must include refuel expenses explicitly, because the maintenance listing hides them.

## Amendment — M12i (31 Dec 2026, ADR-033)

"Add refuel" offers an optional odometer for a car that receives no BMW data. It is saved as a manual odometer reading in the refuel's transaction, not on the refuel: `refuels` has no new column, and consumption, €/km and full-tank tracking stay deferred. The vehicle's fuel type and grade rules are unchanged.

## Alternatives considered

- **Refuel without an expense, with fuel costs computed from refuels.** Rejected: all financial totals derive from canonical expense rows.
- **A boolean flag on expenses instead of the FK.** Rejected: the composite FK lets the database refuse a category change or a lone delete.
- **Stations managed on a separate page with delete.** Deferred: implicit creation plus rename covers the owner's use; delete would need reassignment rules.
