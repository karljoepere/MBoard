# ADR-033 — Cars without BMW data

Status: implemented on `feat/m12i-manual-cars` (Milestone 12i), pending review. Owner decisions of 31 Dec 2026. Amends ADR-018 (one wheel set with two tire sets), ADR-019 (odometer), ADR-022 (picture, option codes, import button) and ADR-028 (BMW switch).

## Context

An invited person will use MBoard with a car that sends no BMW data, so everything is typed. The app already works without a connection, but some of it was made for a connected car: the kilometres had to be entered on their own, option codes one at a time, and the car's picture could only come from a BMW archive. Nothing here makes the app busier for a connected car, and nothing takes away the way to BMW data: a person can start by hand and connect later.

## Decisions

### One definition of "connected"

`bmwDataState(link)` in `packages/domain/src/overview-service.ts` answers two questions from the link and connection state that the Overview already reads:

- **`receivesData`:** the vehicle has a BMW link whose health is neither `none` nor `disconnected`. `action_needed` counts as connected, because it is meant to come back. The mock counts too.
- **`hadLink`:** there is any link row, also a disabled one.

The server decides with it and passes the answer on. No component works it out for itself.

### The odometer on a refuel

- "Add refuel" has one optional field, "Odometer (km), optional", only when the car doesn't receive BMW data. If the car was connected while the form was open, the server refuses the value (`409 odometer_from_bmw`) and saves nothing.
- It becomes an ordinary manual odometer reading at the refuel's time. **It isn't stored on the refuel**, because then two places would hold the same fact: a correction in My Garage would leave the refuel wrong, and a corrected refuel would leave the reading wrong. No fuel figure is worked out from it. So editing a refuel doesn't offer the field, and deleting one keeps the reading.
- The refuel, its expense and the reading are saved in **one transaction**. The rules are those of ADR-032 and the code is the same: `recordManualReading(tx, …)` in `packages/db/src/repositories.ts`. A jump answers `409 odometer_jump_confirmation_required` with nothing saved; "Save anyway" repeats the request with `confirmJump` and the same idempotency key. A reading that conflicts with others is set aside, the refuel is saved, and the message says both.

**Lock order.** Every path that writes a manual reading takes its locks in this order:

1. the request's idempotency key (refuels),
2. the vehicle's odometer lock (an advisory lock),
3. the vehicle's row, `FOR SHARE`,
4. the station (refuels), then the writes.

The vehicle's row is never locked `FOR UPDATE` here, as `addManual` and the review of a reading did before. The odometer lock already lets only one writer in; the row lock only has to keep the vehicle from being archived meanwhile. The stronger lock could deadlock: the worker holds the key share lock of its telemetry rows on the vehicle when it asks for the odometer lock, and a second refuel holds a share lock. An integration test runs 40 rounds of refuels with an odometer against each other and `addManual`, and 40 rounds against BMW ingestion.

### The car's own picture

- The owner can upload a picture in Factory Specification › Edit. It needs a transparent background (at least one fully transparent pixel), because every view puts it straight on a card. Otherwise it goes through the archive picture's pipeline and counts in the same quota.
- `factory_attachments.image_source` (migration `0027`) says where a vehicle image came from: `cardata_archive` or `owner`. A CHECK allows a value only for a vehicle image. An empty value on a vehicle image is read as the archive, so `v0.19.0` can still import a picture after a rollback; the migration sets it on every existing one.
- **BMW's picture is mirrored** on the Overview, in My Garage and on the guest page, as before. **An own picture never is**, because its plate and badges would read backwards. `vehicleImageMirrored(source, view)` in `packages/domain/src/factory.ts` decides for all views, and `vehicleImageAlt` writes the alternative text.
- An archive imported later keeps the own picture, as it keeps facts entered by hand; the preview says so. After removing the own picture an import brings BMW's.
- A guest link always shows the car's picture, so the form says: "Sharing links show this picture too. Hide the plate if others shouldn't see it."

### Several option codes at once

"Add several" is a dialog of its own beside "Add option", not a second mode inside it. The two have different steps: one form is filled in and saved, the other pastes, checks and then saves. A code is a word of three or four letters or digits with at least one digit; three characters get a leading zero, as BMW writes them on older cars. Everything else is ignored, so a list copied from a website works with names in any language. A word such as "E90" also has three characters and a digit, so the check shows every code found, and one without a catalogue name is left out with one press. All codes are saved in one transaction with one audit record; codes the car already has are skipped.

### BMW-only controls

- **"Import BMW archive (XML)"** needs a matching VIN, not a connection, so it is never hidden. For a car that never had a BMW link it is a quiet text link: "Have a BMW CarData archive? Import it".
- **The "BMW connection" reminder switch** shows only when the account has a BMW connection row in any state. The stored preference stays on and isn't touched, so it works from the moment someone connects.

## Consequences

- One additive migration (`0027`), no new dependency, no new permission for the web or the worker role.
- Fuel consumption still isn't possible: a refuel doesn't know its odometer. A later milestone could match readings by time, or add its own field with full-tank tracking.
- A new control that depends on BMW data uses `bmwDataState`; a new place that shows the car's picture uses `vehicleImageMirrored` and `vehicleImageAlt`.
