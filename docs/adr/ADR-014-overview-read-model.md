# ADR-014 — Overview read model and connection-health derivation

Date: 2026-11-28
Status: Accepted; merged through the M4 PR. Amended 21 Dec 2026 (M12b follow-up): the status line shows when data last arrived.

## Context

The Milestone 3 Overview page imported repositories and `@mboard/integrations` directly, cast latest telemetry rows to hide the schema-level nullability of `telemetry_samples.measured_at`, used one generic 24-hour stale marker, hid retained telemetry after disconnect, and conflated connection status with data freshness. Milestone 4 needs one honestly typed view model that never presents unknown as zero, mock as BMW data, or history as live.

## Decision

- **Layering.** `packages/domain` owns `OverviewService`, the `OverviewReadPort`, the view-model types and pure derivations. `packages/db` implements the port with `OverviewReadRepository`. The Overview page renders only the model and imports neither repositories nor `@mboard/integrations`.
- **Descriptor mapping.** Domain must not import integrations, and `packages/db` depends only on domain, so the six Overview descriptor strings are a domain-owned contract (`OVERVIEW_TELEMETRY_DESCRIPTORS`). A unit test in `packages/integrations` asserts they equal `BMW_DESCRIPTORS` and are registry-supported. No new package dependency edge was added.
- **Owner-scoped read.** The service resolves the vehicle with the owner-scoped garage repository and returns nothing for foreign, unknown or archived vehicles. One RLS transaction reads the vehicle's link row whether `enabled` is true or false, joins its connection on `(owner, id, provider_mode)`, and reads only that provider mode's `telemetry_latest`, `telemetry_samples` and `telemetry_availability` rows. Mock and personal partitions are therefore never mixed, including after a mock-to-personal transition or a disconnect.
- **Per-field state.** Each field is `available` (value, canonical unit, measured-at, `bmw` or `mock` provenance), `unavailable` (the vehicle reported no value and none is retained), `under_review`, `invalid`, `no_data` or `not_applicable` (manual vehicle).
  - `telemetry_latest` only ever references accepted, available, timestamped samples. When a later conflicting sample exists at exactly the latest source timestamp, the read marks it `disputed` and the field becomes `under_review`.
  - Quarantined-only history yields `invalid`.
  - A newer unavailable or quarantined report never hides the last valid value; that value keeps its own age.
  - Unexpected units or value kinds are refused rather than relabelled.
- **Fuel percentage.** Use the BMW-reported value when one is available. Otherwise estimate it from litres and `vehicles.fuel_tank_liters`, rounded to a whole percent, capped at 100 between 100 and 105 %, and suppressed above 105 %. Never return both.
- **Connection health.** Rules, checked in order:
  1. No link: `none`.
  2. Link disabled, or connection `disconnected`: `disconnected`.
  3. Any non-`ready` connection status: `action_needed`.
  4. Stream `authorization_failed` or `error`: `action_needed`.
  5. Personal `ready` with stream `subscribed` and `lease_expires_at > now()` evaluated by PostgreSQL: `live`.
  6. Otherwise: `connected_not_streaming`.
- **Mock health.** The deterministic mock is snapshot-only, never holds a lease and is never `live`.
  - `ready` maps to `connected_not_streaming`, labelled "Synthetic mock · snapshots only".
  - Disconnect maps to `disconnected`.
  - Any other status maps to `action_needed`.
- **Presentation.**
  - Each value shows a neutral age (future skew within 5 minutes reads "just now") and its absolute Europe/Tallinn time; there is no stale marker.
  - One status line combines health with the last successful sync (since 21 Dec 2026: with when data last arrived; see the amendment).
  - A disconnected state appears once, in the status line: "Disconnected <time> · last successful sync <time> · showing last received values", falling back to wording without a time when either is unknown and to "no values were received" when nothing was retained (since 21 Dec 2026: "Disconnected <time> · last data received <time> · showing last received values", see the amendment). Value cards carry no extra historical prefix, and subtitles never repeat the disconnect (mock subtitles keep their not-BMW-data warning).
  - The view model exposes `inactiveReason`: `connection_disconnected` or `link_inactive`.
- **Refresh.** A client component calls `router.refresh()` inside a transition. It refreshes every 60 s while the document is visible and health is `live` or `connected_not_streaming`, and once on visibility or focus. Refreshes never overlap, and it makes no provider calls and adds no endpoint.

## Consequences

- No migration was needed: the web role already had `SELECT` on the telemetry tables, and the link row is retained by disconnect.
- Personal-mode health, history and dispute handling are verified with synthetic PostgreSQL tests and the owner's later manual UI review. No live BMW request was made in M4.
- Field-specific stale thresholds were deliberately not introduced. Age is shown neutrally and health is reported separately.
- A link disabled while its connection is not disconnected (a VIN change or archive) keeps the `disconnected` health and history display but is labelled "BMW link inactive since <time>" ("Synthetic mock link inactive" for a mock link) through `inactiveReason: "link_inactive"`.

## Amendment — 21 Dec 2026: the status line shows when data last arrived

**Reason (owner's pilot finding, 21 Dec 2026).** After the first real drive since go-live the line read "Live · last successful sync 21 Dec 2026, 17:18" while the odometer card said "BMW (2 h ago)" at 21:40. `last_successful_sync_at` is set only when a REST snapshot completes (`completeSync`), so data that arrives through the live stream never moved it, and the line looked stale while the cards were current.

**Decision.**

- The line names when **new data last arrived**, through the stream or a REST snapshot: the newest `telemetry_latest.updated_at` of the vehicle in the link's provider mode (`OverviewLinkRecord.lastDataReceivedAt`, read owner-scoped, covered by the table's primary key; no migration). The ingest sets `updated_at` to the receipt time when it stores a measurement newer than the previous one for that descriptor; an older, late, duplicate or conflicting measurement doesn't move it, so a REST snapshot that brings nothing new doesn't either (the health word already says the connection works). Mock data never dates a personal link.
- Wording: "Live · last data received 21 Dec 2026, 19:24", "Connected · not streaming · last data received …", "Synthetic mock · snapshots only · last data received …", "Disconnected <time> · last data received <time> · showing last received values". Without any data: "no data received yet", said once (no "no values were received" after it). When data arrived but none of the Overview's fuel, range or battery fields has a value, the values clause is left out rather than claimed.
- Settings › BMW CarData keeps the REST time, now labelled "Last full sync"; "latest measurement" is unchanged. The cards' own measurement ages are unchanged.
- Tests: `overview-read.integration.test.ts` (a stream message after a REST sync moves the time and leaves the REST time; a late older measurement and a snapshot without anything new don't; another owner's vehicle and the mock partition don't affect it; a newer REST measurement moves it), `overview-presentation.test.ts` (wording), `overview.spec.ts` (E2E wording).

## Amendment — 26 Dec 2026: relative times and the hero (M12c)

**Reason (owner's iPhone sweep, 22–26 Dec 2026).** "Live · last data received 26 Dec 2026, 19:24" repeats a date the owner already knows on the day it matters most, and the hero's "Personal CarData" chip said nothing the status line didn't.

**Decision.**

- The status line's times (also the disconnected and "link inactive" variants) use `formatRecentTime`: "today, 19:24" and "yesterday, 23:25" by the Europe/Tallinn calendar day (calendar-date arithmetic, so DST changes don't move the boundary), the absolute date and time otherwise. The cards' own ages are unchanged.
- The hero shows no provider chip; "Factory specification ›" takes its place at the left of the link row. A mock vehicle keeps a visible "Synthetic mock" label in the hero (`heroModeLabel`), so synthetic data can't be mistaken for the car's.
- Next service unchanged; no read-model or migration change.
