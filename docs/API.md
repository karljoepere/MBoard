# Internal HTTP API — through Milestone 12h

Base path: `/api/v1`. This is a same-origin internal API for the web application, not a public consumer API. JSON requests use `Content-Type: application/json`; successful payloads use `{ "data": ... }`; failures use `{ "error": { "code", "message", "issues?" } }`. Every custom mutation requires an `Origin` exactly matching the configured application origin in addition to the session/invitation credential. Missing, opaque, malformed, and cross-origin values receive `403 invalid_origin`.

Authentication is the Better Auth HttpOnly session cookie. Vehicle ownership is never accepted from request bodies, query parameters, or headers. The server resolves the current user, refreshes their role from PostgreSQL, and passes only that trusted user ID into scoped repositories.

## Identity

### `POST /api/v1/auth/register`

Body: `{ email, name, password, token }`. Registers the exact intended invitation recipient. Password length is 12–128 characters. The opaque invitation token is hashed before lookup and never stored raw. Returns `201` with `{ email, verificationRequired: true, verificationEmailSent }`; `false` means that the account exists but its email could not be sent (M12g). `409 account_exists` for a person who already has an account, also one whose access was withdrawn; the invitation stays unused.

The route applies a database-backed email-keyed rate limit, atomically reserves an unexpired/unrevoked/unused invitation, removes only a prior unadmitted registration for the same email, and invokes Better Auth's supported email signup. New users default to `application_access_enabled=false`. Final consumption locks the invitation row, rechecks reservation/expiry/revocation/email, and atomically marks the invitation consumed and enables application access. A crash or failed/revoked/expired consumption can leave a Better Auth row and captured verification message, but that row cannot sign in or resolve a private application principal; a later valid reservation can safely retry. Direct `POST /api/auth/sign-up/email` calls without the server-only internal credential receive `403`.

Better Auth endpoints under `/api/auth/*` provide login/logout, session listing/revocation, email verification, password reset request/reset, and password-change behavior. Password-reset completion revokes existing sessions.

## Invitations (administrator only)

- `GET /api/v1/invitations` — safe metadata only; never returns a stored token.
- `POST /api/v1/invitations` — body `{ email, expiresInHours }`; returns the raw invitation URL once. `409 account_exists` or `409 access_withdrawn` when the address already has an account (M12g).
- `POST /api/v1/invitations/{invitationId}/revoke` — revokes an active unused invitation.

Administrator permission is checked against the current database role. Administrator status does not affect garage authorization.

## Vehicles

- `GET /api/v1/vehicles?includeArchived=true|false`
- `POST /api/v1/vehicles`
- `PATCH /api/v1/vehicles/{vehicleId}`
- `POST /api/v1/vehicles/{vehicleId}/archive` — archives; keeps the whole history (before M11a this was `DELETE`).
- `DELETE /api/v1/vehicles/{vehicleId}` — permanently deletes an archived vehicle (M11a, see Settings below).
- `POST /api/v1/vehicles/{vehicleId}/select`

Vehicle write body:

```json
{
  "registrationNumber": "string|null",
  "vin": "17-character VIN|null",
  "model": "non-blank string (required)",
  "chassis": "string|null",
  "modelYear": "integer|null",
  "engine": "string|null",
  "fuelType": "gasoline|diesel|electric|hybrid|other|null",
  "preferredFuelGrade": "string|null",
  "fuelTankLiters": "positive number|null",
  "acquiredOn": "YYYY-MM-DD|null",
  "acquisitionKm": "non-negative integer|null",
  "acquisitionPriceEurCents": "non-negative integer|null"
}
```

Unknown values remain `null`; zero is valid where the domain permits it. Selection requires the same owner and a non-archived vehicle. Per-owner advisory transaction locks serialize selection and archive operations. Archiving a non-selected vehicle preserves the current preference; archiving the selected vehicle deterministically chooses the oldest remaining active vehicle, or clears the preference when none remains.

## Manual odometer

- `GET /api/v1/vehicles/{vehicleId}/odometer-readings`
- `POST /api/v1/vehicles/{vehicleId}/odometer-readings` — body `{ km, measuredAt }`, where `km` is a non-negative integer and `measuredAt` is an offset-bearing ISO timestamp.

Every reading is append-only with `manual` provenance and its own timestamp. Measurements more than five minutes ahead of server time are rejected. The first successfully stored accepted value at a timestamp is authoritative; a different mileage at that exact timestamp is stored as `needs_review`. Exact repeated submissions are idempotent: the existing row is returned with HTTP `200` and `meta.duplicate=true` instead of adding history. A new row returns `201` and `meta.duplicate=false`. Legitimate historical values between accepted neighbors remain accepted; chronology conflicts are preserved as `needs_review` and excluded from the latest applicable reading. Since M12h a wrong reading can be marked and a jump is asked about; see "Data accuracy (Milestone 12h)".

## BMW CarData and telemetry

- `GET /api/v1/bmw/connections` — safe owner-scoped connection status; no credentials or external account identifier.
- `POST /api/v1/bmw/connections` — body `{ vehicleId }`; creates/reuses the deterministic mock and queues a snapshot. `409 bmw_connection_in_use` when the connection is linked to another car (M12f: one car per connection).
- `POST /api/v1/bmw/connections/{connectionId}/sync` — body `{ vehicleId }`; owner-scoped, rate-limited, and coalesced. `202 { requested: true, delayedUntil }`: `delayedUntil` is `null`, or the next midnight UTC when the day's 50 BMW requests are used up.
- `POST /api/v1/bmw/connections/{connectionId}/disconnect` — clears credentials/stops future work while preserving normalized history.
- `POST /api/v1/bmw/authorize` — body `{ vehicleId }`; starts personal device authorization only after the exact-owner feature gate. BMW is asked first: `503 bmw_unavailable` (no answer) and `502 bmw_sign_in_refused` change nothing, and a working connection keeps running until the new sign-in is stored. `409 bmw_connection_in_use` for a second car.
- `POST /api/v1/bmw/authorize/{attemptId}/poll` — respects provider interval/state. `202` with `status: "pending"`, `retryAfterSeconds` and `unanswered` (BMW didn't answer; the sign-in is still open), or `mapping_required` with `intendedVehicleId` once the tokens are stored. Safe to repeat; never returns tokens or cars.
- `POST /api/v1/bmw/authorize/{attemptId}/vehicles` — no body (M12f); the PRIMARY cars of the BMW account just signed in to: `{ mappings, intendedVehicleId }`. Changes nothing and can be repeated until a car is linked (10 an hour). `409 bmw_link_claim_unavailable` when the sign-in is no longer open, `503 bmw_provider_unavailable` when BMW doesn't answer.
- `POST /api/v1/bmw/authorize/{attemptId}/link` — body `{ vehicleId, vin, allowCreateContainer }`; verifies exact stored vehicle VIN and PRIMARY mapping, reuses a compatible container, and creates one only after explicit consent. `409 bmw_connection_in_use` for a second car.
- `GET /api/v1/vehicles/{vehicleId}/telemetry` — latest allowlisted measurements for that owner/vehicle; a foreign or unknown vehicle returns an empty collection.

All responses are private/no-store. Personal endpoints fail with `403 personal_bmw_disabled` unless the environment (local development or the owner's production server), provider selection, complete server-only configuration, and exact owner email all agree. Administrator role is not a bypass. The browser never calls BMW. Device authorization start, token polling, PRIMARY mapping and container inspection/creation run server-side inside these web routes; REST snapshots, MQTT streaming, token refresh and all telemetry writes run in the worker through a separately privileged database role. The Overview page reads normalized data server-side and its automatic refresh performs no provider request.

## Status behavior

- `400` invalid input/invitation: wrong fields (`issues`) or malformed JSON
- `401` missing or invalid authenticated session
- `403` missing administrator permission, invalid mutation Origin, blocked public signup, or disabled personal BMW gate
- `404` resource unavailable within the current tenant (does not disclose cross-tenant existence)
- `409` invitation registration finalization conflict, duplicate active schedule, idempotency-key conflict, linked-expense deletion confirmation, VIN locked or VIN correction confirmation required, attachment quota exceeded, file deletion confirmation required, costs on previous-owner work (`previous_owner_costs`), and the M6 tire conflicts (`stale_tire_state`, `chronology_review_required`, `period_overlap`, `km_chronology`, `wheels_in_use`, `wheels_on_car`, `tire_set_in_use`, `tire_set_on_car`, `wheel_set_in_use`, …)
- `413` upload larger than 20 MB or an image above the pixel limit
- `415` unsupported or invalid file type (including HEIC)
- `429` rate limited, or `too_many_uploads` (M12g)
- `500` `internal_error`, "Something went wrong. Try again.": any other error; the log has its code (M12g)

No endpoint accepts `ownerId`, application role, or vehicle membership from a client. Client-supplied `x-real-ip` is ignored. Forwarded IP interpretation is disabled unless an explicitly reviewed proxy CIDR configuration is enabled and the origin is network-restricted to that proxy.

## Maintenance and history (Milestone 5a)

All routes are owner-scoped through the session principal; path IDs must be UUIDs. Vehicle-scoped children are always addressed through `/api/v1/vehicles/{vehicleId}/…`, and a foreign or unknown vehicle or child ID behaves exactly like a nonexistent one. Responses are private/no-store; mutations require the exact same Origin; bodies are strict (unknown fields are rejected). Dates are local `YYYY-MM-DD`, money is integer EUR cents with `null` meaning unknown, and event, expense and baseline dates may not be after today in Europe/Tallinn (`400 future_date`).

- `GET /api/v1/maintenance-types` — `{ catalogue: [{ key, label }], custom: [{ id, name }] }`; the catalogue is read-only and has no intervals.
- `GET /api/v1/vehicles/{vehicleId}/maintenance-schedules` — `{ vehicle, odometer, today, active, inactive }` with each schedule's computed `evaluation` (status, partial, last performed with source, distance/time dimensions, progress), active sorted by urgency; `404` for a foreign/unknown vehicle.
- `POST …/maintenance-schedules` — `{ type: { kind: "catalogue", key } | { kind: "custom", customTypeId } | { kind: "new_custom", name }, intervalKm, intervalMonths, notes, baselineOn, baselineKm }`; at least one interval; `409 duplicate_active_schedule`.
- `PATCH …/maintenance-schedules/{scheduleId}` — `{ intervalKm, intervalMonths, notes, active, baselineOn, baselineKm }`; deactivate/reactivate and set/clear the baseline; reactivation can return `409 duplicate_active_schedule`.
- `GET …/service-events` — events newest first with `workItems` and linked `expenses`; a foreign vehicle returns `[]`. `GET …/service-events/{eventId}` — one event or `404`.
- `POST …/service-events` — `{ occurredOn, odometerKm, performer, notes, workItems: [{ description, scheduleId, performed }] (1–50), idempotencyKey, expense: { category, amountCents, description } | null }`. One transaction; the event odometer never enters odometer history. Returns `201` with `meta.duplicate=false`, or `200` with `meta.duplicate=true` for a retry with the same key; `409 idempotency_conflict` if the key belongs to another vehicle; `400 invalid_schedule` for a schedule that is not this vehicle's.
- `PATCH …/service-events/{eventId}` — replaces the event fields and work items (expenses are edited separately).
- `DELETE …/service-events/{eventId}[?confirmLinkedExpenseDeletion=true][&confirmAttachmentDeletion=true]` — deletes the event and its work items, unlinks resolved action items, and deletes linked expenses only with the confirmation parameter; otherwise `409 linked_expenses_confirmation_required`. Since M5b it also removes the attachment links of the event and the deleted expenses; files left without any link are deleted only with `confirmAttachmentDeletion=true`, otherwise `409 attachment_deletion_confirmation_required` and nothing changes. Returns `{ deleted, deletedExpenses, unlinkedActionItems, deletedAttachments }`.
- `GET/POST …/expenses`, `PATCH/DELETE …/expenses/{expenseId}` — `{ occurredOn, category, amountCents, description, eventId }` (+ `idempotencyKey` on create); one expense per payment; `400 invalid_event` for an event that is not this vehicle's. M6 adds `tireSetId` (uuid | null): optional on POST (default `null`), required on PATCH like every editable field; `400 invalid_tire_set` for a set that is not this vehicle's.
- `GET/POST …/action-items`, `PATCH/DELETE …/action-items/{itemId}` — `{ kind, title, status, priority, deadlineOn, estimatedCostCents, notes, resolvedByEventId }` (+ `idempotencyKey` on create); `resolvedByEventId` requires `status: "completed"`.
- Expense and action-item `DELETE` accept `?confirmAttachmentDeletion=true` (M5b): files attached only to the record are deleted with it; without the flag such a delete returns `409 attachment_deletion_confirmation_required`. Both return `{ deleted: true, deletedAttachments }` or `404 not_found`.

Every create, edit and delete writes an `audit_records` row with a safe summary (counts and change categories, never free text).

### Provenance, precision and previous-owner work (Milestone 5c)

Event and expense views gain these fields. Events: `ownershipScope` (`owner` | `previous_owner`), `occurredOnLatest` (`YYYY-MM-DD` | null; `occurredOn` is the earliest possible date), `odometerPrecision` (`exact` | `approximate` | null, null exactly when `odometerKm` is null), `coverage` (`none` | `warranty` | `insurance`), `source` (`app` | `invoice` | `bmw_service_report` | `bank_record` | `owner_record`) and `sourceReference` (string ≤ 120 | null). Expenses: `occurredOnLatest`, `amountPrecision` (`exact` | `approximate`), `source` and `sourceReference`.

- `POST …/service-events` accepts the M5a body unchanged. `ownershipScope`, `occurredOnLatest`, `odometerPrecision` and `coverage` are optional and default to `owner`, `null`, `exact` when `odometerKm` is set (otherwise `null`) and `none`. The optional `expense` gains an optional `amountPrecision` (default `exact`) and takes the event's dates. `POST …/expenses` likewise accepts optional `occurredOnLatest` (default `null`) and `amountPrecision` (default `exact`).
- `PATCH …/service-events/{eventId}` and `PATCH …/expenses/{expenseId}` must include every editable field, M5c fields included, so an edit never silently resets one. Events need `ownershipScope`, `occurredOnLatest`, `odometerPrecision` and `coverage`; expenses need `occurredOnLatest` and `amountPrecision`.
- `source` and `sourceReference` are never accepted from a request (strict bodies reject them). API-created records are always `source: "app"`, and edits keep the original provenance. Other sources come only from the owner-run history importer (`docs/IMPORT_FORMAT.md`), which runs through the same domain services and is not an HTTP endpoint.
- Validation (`400 invalid_request` from the schema, or the domain code): the latest possible date must not be before the earliest (`invalid_date_range`), and neither may be in the future (`future_date`). Odometer precision must accompany an odometer value and only then, and an approximate amount needs an amount (`invalid_precision`). A source reference must be 1–120 trimmed characters without control characters (`invalid_source_reference`).
- `409 previous_owner_costs`: a previous-owner event cannot carry an expense. Creating one with `expense`, creating or editing an expense whose `eventId` is a previous-owner event, or changing an event with linked expenses to `previous_owner` is refused, and nothing is written. The database enforces the same rule with a composite FK.
- `GET …/service-events` lists all of the vehicle's events, including previous owners'. The History page keeps previous-owner events out of its timeline, filters and costs.

### History pagination (Milestone 5d)

- `GET /api/v1/vehicles/{vehicleId}/history[?type&category&from&to][&cursor][&limit]` — one keyset page of the vehicle's owner timeline (service events and standalone expenses; previous owners' jobs are never part of it). The filters are read exactly like the History page URL (unknown or malformed filter values fall back to their defaults), so "Show more" continues the same filtered timeline. `limit` is a whole number from 1 to 100 (default 20; otherwise `400 invalid_request`). `cursor` continues after the last entry already shown and must be one the server issued (`400 invalid_cursor` otherwise).
- Response: `{ data: HistoryEntry[], meta: { nextCursor, totalCount, costs, version } }`. Entries are the same event (with work items and linked expenses) and standalone-expense records as the other maintenance routes. `nextCursor` is `null` on the last page. `totalCount`, `costs` (`{ recordedCents, knownCount, approximateCount, unknownCount }`) and `version` (a fingerprint used by the History list to reload stale pages after an edit) always describe the whole filtered timeline, never just the page.
- Order: newest `occurredOn` (the earliest possible date) first, then the most recently created record, then the entry key (`event:<id>` / `expense:<id>`) descending as the deterministic tie-breaker. The cursor is the opaque, URL-safe, versioned sort key of the last entry (`h1_<date>_<created ms>_<kind>_<id>`); it carries no owner or vehicle. The server always composes the caller's own filtered timeline first and then returns the entries strictly after the cursor, so a cursor from another vehicle or owner can only position within the caller's own records, and an entry added or deleted meanwhile never causes duplicates or gaps.
- Session required (`401`); UUID path ID (`400`); a foreign or unknown vehicle is `404 not_found`; private/no-store. Read-only, so no Origin check applies.
- Implementation note: the service composes the full filtered timeline in memory (as the History page did before M5d, and as the costs line requires anyway) and slices one keyset page from it. Volumes per vehicle are small; SQL-level paging can replace this behind the same contract if they grow.

### Vehicle identity (VIN policy)

`PATCH /api/v1/vehicles/{vehicleId}` additionally accepts `confirmVinCorrection: boolean`. A vehicle with any personal-mode BMW link row (enabled or disabled) rejects every VIN change with `409 vin_locked` ("This VIN was verified by BMW. To track a different car, add it as a new vehicle."); mock links never lock. Setting a VIN on a vehicle without one needs no confirmation. Changing or clearing an existing unverified VIN without `confirmVinCorrection: true` returns `409 vin_correction_confirmation_required`; nothing is written in either rejection.

## Attachments (Milestone 5b)

Owner-scoped through the session principal like the maintenance routes: UUID path IDs (`400` otherwise), the exact same Origin on mutations (`403 invalid_origin`), and private/no-store responses. A foreign, unknown or guessed vehicle, record or attachment ID behaves exactly like a nonexistent one (`404`). Targets are `service_event`, `expense`, `action_item` or (M6) `tire_set` records **of the same vehicle**. A `tire_set` target accepts images only (M6 follow-up): uploading or linking a PDF to it returns `415 image_required`; the other targets still accept PDFs. Attachment views are `{ id, vehicleId, displayName, mediaType, kind, byteSize, createdAt, links: [{ kind, id }], contentUrl }`; storage keys, owners and checksums are never returned.

- `GET /api/v1/vehicles/{vehicleId}/attachments[?target=<kind>&targetId=<uuid>]` — the vehicle's attachments with their links, or one record's attachments; `meta` is `{ usedBytes, quotaBytes }` for the owner.
- `POST /api/v1/vehicles/{vehicleId}/attachments` — `multipart/form-data` with `target`, `targetId` and exactly one `file`. Uploads and links in one request. The type comes from magic bytes; PDFs are stored unchanged, while JPEG/PNG/WebP are re-encoded as metadata-free WebP (long edge ≤ 2560 px). Returns `201 { data, meta: usage }`. Errors: `413 file_too_large` (over 20 MB, enforced while streaming) or `413 image_dimensions_too_large` (over 80 MP); `415 heic_not_supported` ("HEIC isn't supported — please export the photo as JPEG"), `unsupported_file_type`, `invalid_pdf` or `invalid_image`; `400 empty_file`/`invalid_request`; `404 target_not_found`; `409 quota_exceeded` (250 MB of stored bytes per owner).
- `POST …/attachments/{attachmentId}/links` — JSON `{ target, targetId }`; attaches an existing file of this vehicle to another record of the same vehicle (no copy). Returns `201`, or `200` with `meta.duplicate=true` when the pair already exists.
- `DELETE …/attachments/{attachmentId}/links?target=<kind>&targetId=<uuid>[&confirmFileDeletion=true]` — removes one link. Removing the file's last link deletes the file and its row only with the flag, otherwise `409 file_deletion_confirmation_required`. Returns `{ unlinked: true, fileDeleted }`.
- `GET …/attachments/{attachmentId}/content[?download=true]` — streams the file with `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, a sandboxing `Content-Security-Policy`, `Cross-Origin-Resource-Policy: same-origin` and `Referrer-Policy: no-referrer`. PDFs are `Content-Disposition: attachment`; images are `inline` unless `download=true`. The filename is an ASCII fallback plus an RFC 5987 `filename*`. A row whose file is missing returns `404` and is logged safely.

Every upload, link, unlink and deletion writes an `audit_records` row with a safe summary (file kind and record type only; never names, keys or content).

## Wheels and tires (Milestone 6)

Owner-scoped like the maintenance routes: session required (`401`), UUID path IDs (`400`), the exact same Origin on mutations (`403 invalid_origin`), strict bodies, private/no-store responses, and a foreign, unknown or guessed vehicle, set, wheel set or period behaves exactly like a nonexistent one (`404`). Errors are `{ error: { code, message, detail? } }`; `detail` may hold `otherTireSet: { id, name }` or `review: { before, after }` (each `{ km, measuredAt, provenance }` or null). Dates are local `YYYY-MM-DD` and may not be in the future (`400 future_date`). Every mutation writes a safe audit row (categories only; never brand, model or notes).

- `GET /api/v1/vehicles/{vehicleId}/wheels-tires` — the view: `{ vehicle, today, odometer, openPeriod, current, tireSets: [{ set, status, wheels, breakdown: { distance, before, periods, trackedKm, conflict }, periods, expenses, costs, attachmentCount, deletable }], wheelSets: [{ wheels, usedBy, deletable }] }`. `distance` is `{ state: "exact" | "approximate", km }`, `{ state: "lower_bound", km, approximate }` or `{ state: "unknown" }`.
- `POST …/wheel-sets` — `{ brand, model, front: { diameterIn, widthIn, offsetMm }, rear, frontSpacerMm, rearSpacerMm, notes, idempotencyKey }` (brand or model required; 0.5-step sizes); `201`, or `200` with `meta.duplicate=true` on replay. `PATCH/DELETE …/wheel-sets/{wheelSetId}`; `POST …/archive` and `…/unarchive`. Delete and archive refuse wheels in use (`409 wheel_set_in_use`).
- `GET …/tire-sets` — `[{ id, name, archived }]`, non-archived first (`[]` for a foreign vehicle). `POST …/tire-sets` — `{ brand, model, type, front: { widthMm, aspectRatio, rimDiameterIn, marking }, rear, wheelSetId, distanceBefore: { kind, km }, notes, detachWheelsFromOtherSet?, idempotencyKey, mount?: { date, km, kmPrecision, expectedOpenPeriodId, confirmChronology? } | null }`; `meta.mountedPeriodId` when mounted. `PATCH …/tire-sets/{tireSetId}` (every editable field; `409 use_change_wheels` for a mounted set's wheels), `DELETE` (`409 tire_set_in_use` unless never used), `POST …/archive` (`409 tire_set_on_car`; optional body `{ alsoArchiveWheels: true }` archives the set's current wheels in the same transaction, `meta.wheelsArchived`, `409 wheel_set_in_use` rolls both back; an empty body archives only the set) and `…/unarchive` (`meta.wheelsCleared`). Wheels of a stored set need `detachWheelsFromOtherSet: true` (`409 wheels_in_use` otherwise); wheels on the car under another set are `409 wheels_on_car`.
- `POST …/tire-switches` — `{ targetTireSetId, date, km, kmPrecision, expectedOpenPeriodId, fittingCost: { amountCents, amountPrecision?, performer } | null, idempotencyKey, confirmChronology? }`. One transaction; returns `{ closedPeriodId, openedPeriod, expense, created }` (`201`, or `200` with `meta.duplicate=true`). `409 stale_tire_state` when the open period differs from `expectedOpenPeriodId`; `409 chronology_review_required` with `detail.review`; `400 date_before_open_start`/`km_below_open_start`; `409 already_on_car`, `not_mounted_on_wheels`, `tire_set_archived`, `period_overlap`, `km_chronology`.
- `POST …/tire-sets/{tireSetId}/change-wheels` — `{ wheelSetId, date, km, kmPrecision, expectedOpenPeriodId, idempotencyKey, confirmChronology?, detachWheelsFromOtherSet? }`; the same outcome and conflicts, plus `409 not_on_car` and `400 same_wheels`.
- `POST …/tire-sets/{tireSetId}/periods` — a past period `{ wheelSetId, start, end, idempotencyKey }` where a boundary is `{ on, precision: "exact" | "month", km, kmPrecision }` (a month is normalized to its first day). `PATCH/DELETE …/tire-periods/{periodId}` — `{ wheelSetId, start, end }`; an edit never opens or closes a period (`400 period_end_change`) and the open period's wheels change only through change-wheels.
- `GET …/odometer-nearest?date=YYYY-MM-DD` — the nearest known reading within 60 days `{ km, precision, date, dateExact, source: { kind: "odometer", provenance } | { kind: "service", performer } }` or `null`; read-only (no Origin check); `400` for a malformed date.

## Fuel (Milestone 7)

Owner-scoped like the maintenance routes: session required (`401`, checked before any other work, also on GET), UUID path IDs (`400`), the exact same Origin on mutations (`403 invalid_origin`), strict bodies, private/no-store responses; a foreign, unknown or guessed vehicle, refuel or station behaves like a nonexistent one (`404`, or `400 invalid_station` for a station in a body). Every mutation writes a safe audit row (no locations or amounts).

- `GET /api/v1/vehicles/{vehicleId}/fuel?year=2026` — the Fuel page view: `{ vehicle, options, year, years, summary: { totalCents, centilitres, count, averageMilli }, topStations, monthly | null (only months with refuels), prices | null, list: { entries, nextCursor, totalCount, version }, stations }`. `year` absent, empty or `all` is All time; an invalid year is `400`.
- `GET …/refuels?year=&cursor=&limit=` — newest first, `limit` 1–100 (default 20); `{ data: entries, meta: { nextCursor, totalCount, version } }`; `400 invalid_cursor` for a malformed cursor. Each entry is the refuel with its `station` and derived `priceMilli`.
- `POST …/refuels` — `{ station: { stationId } | { chain, location }, refuelledAt (ISO 8601 with offset), grade, litres, totalCents, idempotencyKey }`; `201`, or `200` with `meta.duplicate=true` on replay; `409 idempotency_conflict` for a key used elsewhere.
- `PATCH …/refuels/{refuelId}` — the same fields without the key; `DELETE …/refuels/{refuelId}` deletes the refuel and its expense.
- `GET …/refuel-form` — the dialog context `{ vehicleId, options, now, chips, stations }`.
- `GET /api/v1/fuel-stations` — the owner's stations with refuel counts; `PATCH /api/v1/fuel-stations/{stationId}` — `{ chain, location }`; `409 station_exists`.
- Errors: `400 future_time`, `invalid_time`, `invalid_litres`, `invalid_total`, `invalid_grade`, `invalid_station`, `invalid_location`; `409 refuels_unsupported` (electric, other or unset fuel type).
- The expense routes return `409 refuel_owned` for PATCH or DELETE of a refuel's expense, `GET …/expenses` omits refuel expenses, and attachments to them are refused like a missing target.

## Modifications (Milestone 9)

Owner-scoped like the maintenance routes: session required (`401`, checked before any other work, also on GET), UUID path IDs (`400`), the exact same Origin on mutations (`403 invalid_origin`), strict bodies, private/no-store responses; a foreign, unknown or guessed vehicle or modification behaves like a nonexistent one (`404`). Every mutation writes a safe audit row (category and state only, never names, links or notes). ADR-021.

- `GET /api/v1/vehicles/{vehicleId}/modifications` — the expense form's choices `[{ id, name, category, status }]`, installed first (newest installed date, then undated, then fitted before ownership), then removed (newest removal first); `[]` for a foreign vehicle.
- `POST …/modifications` — `{ name, category, brand, partNumber, url, notes, fittedBeforeOwnership, installed, originalPartKept, customFields, idempotencyKey, status?, removed? }` where a point is `{ on, precision: "exact" | "month" | null, km, kmPrecision: "exact" | "approximate" | null }` (a month date is normalized to its first day; a date and its precision, and a km and its precision, are set together), `customFields` is `[{ label, value }]` (≤ 10, label 1–40, value 1–200, labels unique ignoring case), `url` is an http(s) link or `null`, empty text is stored as `null`. `status` defaults to `installed`, `removed` to the empty point. `201`, or `200` with `meta.duplicate=true` on a replay on the same vehicle; `409 idempotency_conflict` for a key used on another vehicle.
- `PATCH …/modifications/{modificationId}` — every field above except the key (a full replacement). Marking as removed is a PATCH with `status: "removed"` and the removal point; a status of `installed` clears the removal fields.
- `DELETE …/modifications/{modificationId}` — only without linked expenses and attachments; otherwise `409 modification_in_use`.
- Errors: `400 invalid_name`, `invalid_text`, `invalid_url`, `invalid_custom_fields`, `invalid_date`, `invalid_precision`, `future_date`, `invalid_date_range` (removal before installation, month-aware), `invalid_km_range`, `removed_fields_not_allowed`, `installed_after_acquisition` (fitted before ownership but installed after the vehicle's acquisition date or km).
- Expenses: `POST …/expenses` accepts an optional `modificationId` (default `null`); `PATCH …/expenses/{expenseId}` requires it (`null` to unlink). `400 invalid_modification` for another vehicle's or owner's modification and for a fuel expense with a modification (also when a linked expense is changed to fuel); `400 expense_link_conflict` for a tire set and a modification together. Refuel-owned expenses still answer `409 refuel_owned` first.
- Attachments: target kind `modification` (images and PDFs, like the M5b targets).

## Factory Specification (Milestone 10a)

Owner-scoped like the other vehicle routes: session required (`401`, checked before any other work, also on GET), the vehicle id must be a UUID (`400`), the exact same Origin on mutations (`403 invalid_origin`), strict JSON bodies, private/no-store responses; a foreign or unknown vehicle behaves like a nonexistent one (`404`), and an archived vehicle is read-only (`404` on mutations). Every mutation writes a safe audit row (counts and kinds only). ADR-022.

- `GET /api/v1/vehicles/{vehicleId}/factory-specification` — `{ vehicle: { id, model, vin }, hero: { title, meta, paint: { value, code } | null, built }, empty, factGroups: [{ group, label, rows: [{ key, label, value, code, source }] }], facts: [{ key, label, value, code, rawValue, source }], options: [{ code, name, catalogueName, bmwName, nameOverride, group, groupLabel, source }], image: { attachmentId, contentUrl, source } | null, documents: [attachment] }` (the image's `source` is `cardata_archive` or `owner`, M12i). `source` is `cardata_archive`, `air_report` or `owner` (the VIN row has `null`).
- `POST …/factory-specification/import?mode=preview|apply` — multipart with one field `file` (the CarData archive XML, at most 5 MB, enforced while streaming). `preview` returns `{ plan }` and changes nothing; `apply` executes the same plan in one transaction and returns `{ plan, result: { factsSet, factsChanged, factsKept, optionsAdded, optionsRemoved, image } }`. A plan lists `facts` (`set`, `changed` with before/after, `kept` with the current hand entry and the archive's value), `unchangedFacts`, `skippedValues`, `options: { added, removed, unchanged, keptManual, ignoredTokens }`, `image` (`new`, `replaced`, `unchanged`, `not_in_archive`, `kept_own`) and `changes`. Errors: `400 invalid_request` (not multipart, no single `file`, bad mode), `400 invalid_archive` (wrong root, no basic data, `<!DOCTYPE`/`<!ENTITY`, invalid UTF-8, malformed XML or an unreadable image), `413 archive_too_large`, `422 vehicle_vin_missing` ("Add the VIN in My Garage first."), `422 archive_vin_mismatch`, `409 quota_exceeded` (the image).
- `PATCH …/factory-specification/facts` — `{ facts: [{ key, label?, value: string | null, code?, source?: "air_report" | "owner" }] }` (source defaults to `owner`; `label` identifies an own field, `key: "custom"`). A value sets or replaces the fact, `null` deletes it; facts not sent are unchanged. Errors: `400 invalid_fact_value`, `invalid_fact_code`, `invalid_custom_label`, `duplicate_fact_edit`, `too_many_custom_facts`, `invalid_source`; `409 duplicate_custom_label`.
- `POST …/factory-specification/options` — `{ code, name?, source? }` → `201` with the option view. `400 invalid_option_code` (not four letters or digits; three with a digit get a leading zero, M12i), `option_name_required` (outside the catalogue), `invalid_option_name`; `409 option_exists`.
- `PATCH …/factory-specification/options/{code}` — `{ name: string | null }` (empty or the catalogue name clears the override). `DELETE …/options/{code}` removes the option whatever its source. The code is validated by the service; an invalid or unknown code is `404`.
- `DELETE …/factory-specification/image?confirmFileDeletion=true` — removes the vehicle image; `409 file_deletion_confirmation_required` without the flag when the file would be deleted; `404` without an image. Returns `{ removed: true, fileDeleted }`.
- Attachments: target kind `factory_specification` with `targetId` = the vehicle id (PDFs and images). The vehicle image is an internal link the attachments routes do not accept; its content is served by the usual `…/attachments/{attachmentId}/content` route.

## Gallery (Milestone 10b)

Owner-scoped like the other vehicle routes (ADR-023): session required (`401`, checked before any other work, also on GET and the content route), UUID path IDs (`400`), the exact same Origin on mutations (`403 invalid_origin`), strict JSON bodies, private/no-store responses; a foreign or unknown vehicle, photo or album behaves like a nonexistent one (`404`), and an archived vehicle is read-only (`404` on mutations). Every mutation writes a safe audit row (counts only, never captions, names or file data). Photo views never contain storage keys, checksums, coordinates or EXIF fields other than the date and the derived town: `{ id, vehicleId, caption, takenLocal, place: { name, countryCode } | null, createdAt, date: { kind: "taken" | "added", date }, width, height, thumbnailWidth, thumbnailHeight, albumIds, thumbnailUrl, fullUrl, downloadUrl }`. Album views: `{ id, name, photoCount, coverPhotoId, cover: { photoId, thumbnailUrl, width, height } | null }`.

- `GET /api/v1/vehicles/{vehicleId}/gallery` — `{ usage: { usedBytes, quotaBytes }, albums, photoCount, photos (first 48), nextCursor }`.
- `GET …/gallery/photos?cursor=&album=` — the next page of all photos or of one album: `{ photos, nextCursor }`. `400 invalid_cursor`; an unknown album `404`.
- `POST …/gallery/photos` — multipart with one field `file` and an optional `albumId`; `201` with the photo and `meta: { usedBytes, quotaBytes }`. Errors: `400 empty_file`, `400 invalid_album`, `400 invalid_request` (not multipart, not exactly one file), `413 file_too_large` (20 MB, enforced while streaming), `413 image_dimensions_too_large`, `413 gallery_quota_exceeded` ("Your gallery is full (500 MB). Delete photos to make room."), `415 heic_unsupported`, `415 unsupported_type` (PDFs included), `415 invalid_image`.
- `PATCH …/gallery/photos/{photoId}` — `{ caption: string | null }` (blank clears); `400 invalid_caption`.
- `DELETE …/gallery/photos/{photoId}` — deletes the photo from the gallery and every album (files after the commit); `{ deleted: 1 }` with usage.
- `POST …/gallery/photos/delete` — `{ photoIds }` (1–100, all validated first, one transaction); `400 no_photos`, `too_many_photos`, `invalid_photos`.
- `GET …/gallery/photos/{photoId}/content?size=thumb|full[&download=1]` — the WebP with the hardened file headers; inline, or `attachment` named "MBoard photo YYYY-MM-DD.webp". Another size → `400`.
- `POST …/gallery/albums` — `{ name }` → `201`; `400 invalid_album_name`, `409 duplicate_album_name` ("You already have an album with that name.").
- `PATCH …/gallery/albums/{albumId}` — `{ name?, coverPhotoId?: uuid | null }` (at least one); `400 invalid_cover` (not in the album), `409 duplicate_album_name`.
- `DELETE …/gallery/albums/{albumId}` — deletes the album and its links only; the photos stay.
- `POST …/gallery/albums/{albumId}/photos` — `{ photoIds }` (1–100) → `{ added }`; photos already in the album are not an error.
- `DELETE …/gallery/albums/{albumId}/photos` — `{ photoIds }` → `{ removed }`; photos not in the album are ignored; removing the cover clears it.

## Settings (Milestone 11a)

ADR-024. Responses are private/no-store.

- `POST /api/auth/change-password` (Better Auth) — `{ currentPassword, newPassword }`. The server always signs every other session out (`revokeOtherSessions` is forced) and audits `account.password_changed`. `400 INVALID_PASSWORD`, `400 PASSWORD_TOO_SHORT`/`PASSWORD_TOO_LONG` (12–128 characters), `401` without a session, `429` after three requests in ten seconds.
- `GET /api/v1/export` — streams the signed-in owner's data as `MBoard export YYYY-MM-DD.zip` (Tallinn date). `401`; `429 export_in_progress` while the same owner's export is being prepared or downloaded; `500 export_failed`. An optional `started` token (8–40 characters a–z, 0–9) is echoed in the one-minute cookie `mboard_export` as `<token>.<ok|export_in_progress|failed>`, which tells the page that the download began. `HEAD` → `405`. Contents: BUSINESS_LOGIC "Export".
- `DELETE /api/v1/vehicles/{vehicleId}` — `{ "confirmModel": "<the vehicle's model>" }` (trimmed, case ignored); `{ deleted: true }`. Session and exact Origin required. `404 not_found` (missing, foreign or malformed id), `409 vehicle_not_archived`, `400 confirmation_mismatch`, `409 vehicle_bmw_linked`, `400 invalid_request` (no or malformed body).
- `GET /api/v1/admin/overview` — administrators only: `{ users: [{ id, email, role, status, joinedAt, lastSignInAt, storedBytes }], health: { database: { reachable, latestMigration }, freeDiskBytes, totalDiskBytes, storedBytes, email, backup, worker, reminders } }`. `401` anonymous and `404` member, both before any work.
- `GET /manifest.webmanifest` and the icons are public.

## Guest links (Milestone 11b)

ADR-025. Owner routes need a session; mutations need the exact same Origin. Responses are private/no-store and never contain a secret's hash.

- `GET /api/v1/guest-links` — the owner's links, newest first: `{ data: [{ id, vehicleId, vehicleModel, name, status: active|paused|expired|revoked, include, albumCount, includes, expiresAt, revokedAt, viewCount, lastViewedAt, createdAt }] }`. `paused`: not revoked or expired, but the vehicle is archived, so the link doesn't open.
- `POST /api/v1/guest-links` — strict body `{ name, vehicleId, expiresInDays: 1|7|30, include: { vin, history, maintenance, modifications, wheelsTires, factory, costs, documents, photoPlaces }, albumIds }`; every choice is required (nothing is included by leaving it out). `201 { data: { id, url, expiresAt } }`: `url` holds the secret and is returned only here. `400 invalid_name` (1–60 characters after trimming, one line), `400 invalid_album` (an album that isn't one of that vehicle's), `400 invalid_request`, `404 not_found` (a missing, foreign or archived vehicle). Audit `guest_link.created` (name and scope).
- `POST /api/v1/guest-links/{linkId}/revoke` — `{ data: { revoked: true } }`; revoking again succeeds and changes nothing. `404 not_found`. Audit `guest_link.revoked`.
- `DELETE /api/v1/guest-links/{linkId}` — removes an expired or revoked link (and its album choices) from the list: `{ data: { removed: true } }`. `409 guest_link_active` for a link that still works or is paused, `404 not_found`. Audit `guest_link.removed`.
- There is no update route: a link's choices can't change (create a new link instead).

Guest routes (no session; never under `/api/v1`):

- `GET /share/{secret}` — valid: counts one view, sets the HttpOnly cookie `mboard_share` and answers `303` to `/share`. Anything else: the neutral page, `404` (`429` after 20 failed lookups per minute from one client). `HEAD` answers the same without counting a view.
- `GET /share` — the server-rendered guest page for the cookie's link; no or an invalid cookie → the neutral page (`404`).
- `GET /share/files/{image|photo|document}/{id}[?size=thumb|full]` — a file the cookie's link includes (SECURITY "Milestone 11b"); anything else the neutral `404`.

## Health (Milestone 12a)

### `GET /api/health`

Public by design (no session, no Origin check) for Docker's health check, the worker's heartbeat and Healthchecks. Runs `select 1` as the runtime role with a 3 s limit. `200 {"status":"ok"}` or `503 {"status":"unavailable"}`; nothing else, `Cache-Control: no-store`, `X-Robots-Tag: noindex`. Outside `/api/v1` because it is an operational endpoint, not part of the application API.

## Two-factor sign-in (Milestone 12b)

ADR-027. Better Auth's `twoFactor` plugin under `/api/auth/two-factor/*` (not `/api/v1`), used by the sign-in page and Settings › Account. Mutations need the exact Origin (Better Auth's check); every answer is `Cache-Control: private, no-store`. Error answers are `{ code, message }`; the page maps the codes to its own wording.

- `POST /api/auth/sign-in/email` — unchanged for accounts without two-factor. With two-factor on: `200 { twoFactorRedirect: true, twoFactorMethods }`, **no session**, and the signed HttpOnly cookie `better-auth.two_factor` (`__Secure-` prefix in production, 10 minutes). A valid remembered-device cookie skips this and signs in.
- `POST /api/auth/two-factor/verify-totp` — `{ code, trustDevice? }`. At the code step (challenge cookie): `200 { token, user }` and the session cookie (plus the remembered-device cookie with `trustDevice: true`). With a session: confirms a new setup — turns two-factor on, signs every other session out, forgets remembered devices, replaces the session; audit `account.two_factor_enabled`. Errors: `401 INVALID_CODE`, `401 INVALID_TWO_FACTOR_COOKIE` (missing, expired or used challenge), `400 TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE` (5 per challenge; the challenge is gone), `429 ACCOUNT_TEMPORARILY_LOCKED` (10 consecutive failures, 15 minutes), `401 SIGN_IN_NOT_ALLOWED` (the account's access was withdrawn during the code step; the challenge is gone), `400 TOTP_NOT_ENABLED`, `500 TWO_FACTOR_CHANGE_FAILED` (setup: the clean-up failed and two-factor stayed off), `429` (rate limit: 10 per minute per client IP).
- `POST /api/auth/two-factor/verify-backup-code` — `{ code, trustDevice? }` at the code step; `200 { token, user }`, the code is used up; audit `account.two_factor_backup_code_used`. `401 INVALID_BACKUP_CODE` (wrong or used), `409` (the same code was just used concurrently), the challenge and lockout errors above, `429` (10 per minute).
- `POST /api/auth/two-factor/enable` — session, `{ password }` (MBoard forces `method: "totp"` and its issuer). `200 { totpURI, backupCodes }`; nothing is active until the first code. `400 INVALID_PASSWORD`, `400 TOTP_ALREADY_ENABLED`, `429` (5 per minute).
- `POST /api/auth/two-factor/generate-backup-codes` — session, `{ password }`; `200 { status, backupCodes }` (10 new codes; the earlier ones stop working); audit `account.two_factor_backup_codes_created`. `400 INVALID_PASSWORD`, `400 TWO_FACTOR_NOT_ENABLED`, `429` (5 per minute).
- `POST /api/auth/two-factor/disable` — a valid session (its age is not checked: better-auth 1.7.27's `sensitiveSessionMiddleware` reads the session from the database only; corrected 21 Dec 2026) and `{ password }`; `200 { status }`, the secret and codes are deleted, remembered devices forgotten, the session replaced; audit `account.two_factor_disabled`. `400 INVALID_PASSWORD`, `401` without a session, `429` (5 per minute).
- `POST /api/auth/two-factor/get-totp-uri`, `/send-otp`, `/verify-otp` — disabled: `404`. The secret is never returned after setup.
- A password change (`/change-password`) or reset (`/reset-password`) also forgets every remembered device.

Settings › Account receives only `{ enabled, backupCodesRemaining }`, computed on the server (`lib/server/two-factor-status.ts`); no route returns existing backup codes.

## Email reminders (Milestone 12d)

Signed-in and admitted users only, own settings only; `Cache-Control: private, no-store`. Mutations check the origin.

- `GET /api/v1/reminder-preferences` → `{ data: { maintenance, deadlines, bmw } }` (booleans; all `true` when never changed).
- `PATCH /api/v1/reminder-preferences` with one or more of the three booleans → the saved preferences. Unknown fields are refused with `400`.
- `POST /api/v1/reminder-preferences/preview` (no body) → `{ data: { empty } }` after sending today's digest to the user's own address; `empty` is true when there is nothing to remind about. `429 preview_limit` after 3 in one Tallinn day, `502 delivery_failed` when the email could not be sent.
- `GET /api/v1/admin/overview`: `health.reminders` has `lastRunAt`, `lastSuccessAt`, `lastFailureAt` and `emailsSent`.

## BMW reliability (Milestone 12f)

- `GET /api/v1/bmw/connections`: each connection also has `vehicle` (`{ id, model, linked }` or `null`; after a disconnect the last car with `linked: false`) and `openSignIn` (`{ attemptId, vehicleId }` while a car is still to be chosen, else `null`).
- `GET /api/v1/admin/overview`: `health.dataAlarm` has the time of the last check and the codes of what is failing (ADR-030); empty when all is well.

## Sign-in and access (Milestone 12g)

ADR-031.

- `POST /api/auth/sign-in/email` — `401 INVALID_EMAIL_OR_PASSWORD` for a wrong password, an unknown address and an account without access alike; `403 EMAIL_NOT_VERIFIED` only after the right password; `429` above 5 a minute or 20 in 15 minutes per email and client address, or 50 in 15 minutes per email.
- `POST /api/auth/send-verification-email` — `{ email, callbackURL }`; always the same `200`. Sends to an admitted, unverified account, 3 an hour per recipient and 30 a day in total. The link works for 24 hours.
- `POST /api/auth/request-password-reset` — `{ email, redirectTo }`; always the same `200`, with the same limits. The link works for one hour.
- Both email routes also answer `429` above 3 requests a minute per client address. `403 INVALID_ORIGIN`, `INVALID_CALLBACK_URL` or `INVALID_REDIRECT_URL` for another site.
- `POST /api/auth/update-user` — `404`; not used.
- `POST /api/v1/admin/users/{userId}/withdraw-access` (administrators only, no body) → `{ data: { sessions, guestLinks, bmwSignIns, bmwConnections } }`, the numbers of what was ended. `409 own_access`, `last_administrator`, `already_withdrawn` or `never_admitted`; `404` for an unknown user and, as for an unknown route, for a member.
- `POST /api/v1/admin/users/{userId}/restore-access` (administrators only, no body) → `{ data: { restored: true } }`. `409 already_admitted` or `never_admitted`.
- `GET /api/v1/admin/overview`: a user's `status` is `Admitted`, `Access withdrawn` or `Pending` (a registration that was never finished).
- `POST` and `PATCH` of a vehicle: `409 duplicate_vin` when the owner already has a vehicle with this VIN.
- Attachment and gallery uploads: `429 too_many_uploads` above 2 at a time per owner or 4 in total.

## Data accuracy (Milestone 12h)

ADR-032. All routes are owner-scoped like the other vehicle routes (session, exact Origin on mutations, UUID path IDs).

- `PATCH /api/v1/vehicles/{vehicleId}/odometer-readings/{readingId}` — `{ action: "reject" | "restore" }` and nothing else. Marks a reading as wrong or restores it and checks the set-aside readings again. Returns `{ data: reading, meta: { accepted } }`, where `accepted` is the number of set-aside readings that fit now. Repeating it changes nothing. `404` for an unknown or foreign reading and for an archived vehicle.
- `POST …/odometer-readings` — optional `confirmJump`. `409 odometer_jump_confirmation_required` with `error.detail.jump` (`{ differenceKm, lastKm, lastMeasuredAt }`) for a value far above the last accepted reading; nothing is saved. `POST` and `PATCH …/service-events` take `confirmJump` too; tire switches, changes of wheels and first mounts use their `confirmChronology`.
- `GET …/odometer-readings` — `reviewStatus` is `accepted`, `needs_review` or `rejected`; `rejectedAt` is set for the last one.
- `POST /api/v1/vehicles/{vehicleId}/restore` (no body) — brings an archived vehicle back: `{ data: { restored: true } }`; `404` when there is no such archived vehicle.
- **`updatedAt` is required** in `PATCH` of a vehicle, refuel, service event, action item, expense, maintenance schedule, modification, tire set, wheel set and tire period: the value of the record the edit was made from. `409 record_changed` ("This record was changed elsewhere. Reload it.") when the record has another one; nothing is written.
- `PATCH …/service-events/{eventId}` — optional `moveExpenseDates`: linked expenses that have the event's old date get the new one in the same transaction.

## Cars without BMW data (Milestone 12i)

ADR-033 and the M12i amendment of ADR-018. The routes are owner-scoped like the others of their section: session first (`401`), exact Origin on mutations, a foreign vehicle is `404`.

- `POST …/refuels` — optional `odometerKm` (0 to 9,999,999) and `confirmJump`. The reading is saved with the refuel in one transaction. `meta` is `{ duplicate, odometer }`, where `odometer` is `recorded`, `needs_review` (set aside), `duplicate` (this reading existed), `rejected` (this exact reading is marked as wrong) or `null` (none sent, or a replay). `409 odometer_jump_confirmation_required` with `error.detail.jump`: nothing is saved; repeat the same request with the same `idempotencyKey` and `confirmJump: true`. `409 odometer_from_bmw`: the vehicle receives BMW data; nothing is saved. `PATCH …/refuels/{refuelId}` takes neither field.
- `GET …/refuel-form` — `asksOdometer`: whether the form offers the odometer.
- `POST …/factory-specification/option-list` — `{ options: [{ code, name? }] (1–100), source? }` → `{ data: [option views added], meta: { added, skipped } }`, `201`, or `200` when nothing was added. One transaction and one audit record (`factory.options_added`). Existing codes are skipped. Any invalid code or missing name refuses the whole list (the errors of `POST …/options`, and `400 too_many_options`).
- `POST …/factory-specification/image` — multipart with one field `file`, the owner's own picture. `{ data: { change } }` with `added` or `replaced` and `201`, or `unchanged` and `200` for the same picture again. It replaces the current one, whatever its source. Errors: `413 picture_too_large` (over 20 MB) and `picture_dimensions` (over 80 megapixels), `415 picture_type` (not PNG or WebP) and `picture_unreadable`, `422 picture_not_transparent`, `409 quota_exceeded`, `429 too_many_uploads`.
- `POST …/tire-switches` — optional `fitOntoCarWheels` (default `false`): the target set has no wheels and goes onto those on the car. Without it `409 not_mounted_on_wheels` as before; with it, for a set that has its own wheels meanwhile, `409 stale_tire_state`.
- `POST …/tire-sets` — with `mount`, `wheelSetId` may be the wheels that are on the car when `detachWheelsFromOtherSet` is `true`; without it `409 wheels_on_car` as before.
- `GET /api/v1/reminder-preferences` is unchanged and always has all three values, also when the page hides the BMW switch.
