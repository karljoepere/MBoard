# ADR-020 — Expenses page: scope reduction and expense statistics

Date: 2026-12-06
Status: Accepted with the Milestone 8 implementation (owner decisions of 5 Dec 2026); pending owner review

## Context

UI_SPECIFICATION §06 planned a "Statistics & Expenses" page with four tabs (Overview, Mileage & Activity, Expenses, Ownership Costs), a shared period selector with custom ranges, monthly and yearly mileage, a daily driving heatmap, seasonal comparison, recorded cost per km and fuel per km, and optional depreciation/TCO. On 5 December 2026 the owner reduced Milestone 8 to the statistics that today's data supports reliably:

- **Mileage needs steady daily odometer readings.** Odometer data arrives from manual entries and BMW CarData only while the worker runs; until the worker runs on a hosted server, readings are sporadic. A heatmap, monthly/yearly mileage, seasonal comparison, cost/km and fuel/km would rest on gaps or invented interpolation.
- **Depreciation/TCO needs a current-value guess.** There is no reliable value source and no automatic market estimate is allowed.
- **Custom ranges, a monthly costs chart and an Overview costs card** add surface without a current owner need.

## Decision

- **A simple Expenses page** at the existing route `/statistics-expenses`; page title and navigation label "Expenses". It shows the selected vehicle.
- **Source:** every canonical expense row of the vehicle, **including refuel-owned fuel expenses** (M7 hides them from the maintenance listing, so `ExpenseStatisticsRepository` reads `expenses` directly with left joins to `refuels` and `service_events`), owner and vehicle filtered explicitly with the RLS owner context. Rows linked to a previous-owner event are dropped by a domain guard (the database already forbids them, ADR-017). The purchase price is never part of a total, average, category or year.
- **Derived on the server** in pure domain functions (`packages/domain/src/expense-statistics.ts`) through `ExpenseStatisticsService`; the page renders the view directly. No API route was added (nothing on the client needs the data as JSON), no migration and no dependency.
- **Periods:** All time (default) and each calendar year with expenses (chips, newest first). Membership uses `occurred_on`, the stored Europe/Tallinn date.
- **Figures:** Total spent (with, in the current year only, the difference to the same date range last year when the car was owned for all of it, i.e. acquired on or before 1 January last year; 29 Feb compares with 28 Feb); Average per month = total ÷ (owned days ÷ 30.4375), owned days running from the later of the period start and the acquisition date to the earlier of the period end and today, both inclusive (without an acquisition date the period alone counts; All time then starts at the earliest expense); the number of expense rows; By category (largest first, amount and a whole-percent share by largest remainder so the shares sum to 100); the five biggest expenses (ties by the newer date); a per-year chart (All time, at least two years; a year without expenses keeps its place on the axis with no bar); Cost of ownership (All time, with a purchase price: price + recorded expenses).
- **Precision:** unknown amounts are never €0; sums use known amounts and the page states how many are unknown ("1 amount unknown, not included"); a category or year with only unknown amounts shows "Unknown". A sum is "≈" when it includes an approximate amount or an expense whose date range reaches past the period end.
- **Links:** a category opens History filtered by category and the year's dates; Fuel with refuels opens the Fuel page (same year), because refuels are listed only there. A biggest expense opens its record: a refuel the Fuel page of its year, an event-linked expense its event in History (`?entry=event:<id>`), a standalone expense its History entry (`?entry=expense:<id>`).

## Deferred (recorded, not scheduled)

- Mileage & Activity tab, monthly/yearly mileage, the daily heatmap, seasonal comparison, cost/km and fuel/km — until the worker runs on a hosted server and daily odometer coverage can be shown honestly.
- Depreciation/TCO — needs a current-value estimate the owner provides; no automatic market value.
- Custom date ranges, a monthly costs chart and an Overview costs card.

## Consequences

- Every figure on the page is reproducible from canonical expense rows and the vehicle's acquisition fields; nothing is stored.
- The page is read-only and adds no write path, so no new authorization surface beyond the owner-scoped read.
- When mileage statistics are approved later, they need their own coverage rules (BUSINESS_LOGIC "Mileage and history") and can add sections or tabs to this page without changing these rules.

## Amendment — 26 Dec 2026: "Add expense" on the page and Cost per km (M12c)

**Reason (owner's finding, 26 Dec 2026, iPhone sweep).** On the Expenses page the owner looked for a way to add the cost they were thinking about and had to leave for History or Quick actions. The page was read-only by design (above), but nothing in that decision needed the page to be without an entry point: the write path already exists and is owner-scoped. The owner also asked for one running-cost figure that needs no daily odometer coverage.

**Decision.**

- **"Add expense"** sits in the page-action row (the History layout), also in the empty state. It opens the existing `ExpenseLauncher` with the vehicle's own service events, tire sets and modifications, and posts to the existing `POST /api/v1/vehicles/{vehicleId}/expenses`; after saving, `router.refresh()` re-renders the statistics on the server. No new route, no authorization change; Fuel stays out of the category list (refuels are added on the Fuel page). The page itself still derives every figure from canonical rows and stores nothing.
- **Cost per km** — a fourth summary card in **All time only** (hidden in year views, where a distance for the year would need the daily coverage still deferred above): the same expenses as All-time Total spent ÷ (latest accepted odometer reading − `vehicles.acquisition_km`). Sub-line "Recorded costs ÷ 35,555 km since 8 Jul 2024" (or "since purchase" without a purchase date). "≈" when the latest reading is approximate or the total includes an approximate amount; the odometer at purchase has no precision field, so it counts as exact (adding one would need a migration). "Unknown" with a short reason when the odometer at purchase or a reading is missing, the distance is zero or negative, or no amount is known — never €0; a positive value below half a cent reads "Less than €0.01". Pure domain function `costPerKm` in `expense-statistics.ts`; `ExpenseStatisticsService` reads the latest reading through the odometer port for All time only.
- The deferred list above stays deferred (monthly/yearly mileage, heatmap, fuel/km and per-period cost/km).
