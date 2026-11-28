# ADR-014 — Overview read model and connection-health derivation

Date: 2026-11-28
Status: Accepted; merged through the M4 PR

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
  - One status line combines health with the last successful sync.
  - A disconnected state appears once, in the status line: "Disconnected <time> · last successful sync <time> · showing last received values", falling back to wording without a time when either is unknown and to "no values were received" when nothing was retained. Value cards carry no extra historical prefix, and subtitles never repeat the disconnect (mock subtitles keep their not-BMW-data warning).
  - The view model exposes `inactiveReason`: `connection_disconnected` or `link_inactive`.
- **Refresh.** A client component calls `router.refresh()` inside a transition. It refreshes every 60 s while the document is visible and health is `live` or `connected_not_streaming`, and once on visibility or focus. Refreshes never overlap, and it makes no provider calls and adds no endpoint.

## Consequences

- No migration was needed: the web role already had `SELECT` on the telemetry tables, and the link row is retained by disconnect.
- Personal-mode health, history and dispute handling are verified with synthetic PostgreSQL tests and the owner's later manual UI review. No live BMW request was made in M4.
- Field-specific stale thresholds were deliberately not introduced. Age is shown neutrally and health is reported separately.
- A link disabled while its connection is not disconnected (a VIN change or archive) keeps the `disconnected` health and history display but is labelled "BMW link inactive since <time>" ("Synthetic mock link inactive" for a mock link) through `inactiveReason: "link_inactive"`.
