# Internal HTTP API — through Milestone 3

Base path: `/api/v1`. This is a same-origin internal API for the web application, not a public consumer API. JSON requests use `Content-Type: application/json`; successful payloads use `{ "data": ... }`; failures use `{ "error": { "code", "message", "issues?" } }`. Every custom mutation requires an `Origin` exactly matching the configured application origin in addition to the session/invitation credential. Missing, opaque, malformed, and cross-origin values receive `403 invalid_origin`.

Authentication is the Better Auth HttpOnly session cookie. Vehicle ownership is never accepted from request bodies, query parameters, or headers. The server resolves the current user, refreshes their role from PostgreSQL, and passes only that trusted user ID into scoped repositories.

## Identity

### `POST /api/v1/auth/register`

Body: `{ email, name, password, token }`. Registers the exact intended invitation recipient. Password length is 12–128 characters. The opaque invitation token is hashed before lookup and never stored raw. Returns `201` with `{ email, verificationRequired: true }`.

The route applies a database-backed email-keyed rate limit, atomically reserves an unexpired/unrevoked/unused invitation, removes only a prior unadmitted registration for the same email, and invokes Better Auth's supported email signup. New users default to `application_access_enabled=false`. Final consumption locks the invitation row, rechecks reservation/expiry/revocation/email, and atomically marks the invitation consumed and enables application access. A crash or failed/revoked/expired consumption can leave a Better Auth row and captured verification message, but that row cannot sign in or resolve a private application principal; a later valid reservation can safely retry. Direct `POST /api/auth/sign-up/email` calls without the server-only internal credential receive `403`.

Better Auth endpoints under `/api/auth/*` provide login/logout, session listing/revocation, email verification, password reset request/reset, and password-change behavior. Password-reset completion revokes existing sessions.

## Invitations (administrator only)

- `GET /api/v1/invitations` — safe metadata only; never returns a stored token.
- `POST /api/v1/invitations` — body `{ email, expiresInHours }`; returns the raw invitation URL once.
- `POST /api/v1/invitations/{invitationId}/revoke` — revokes an active unused invitation.

Administrator permission is checked against the current database role. Administrator status does not affect garage authorization.

## Vehicles

- `GET /api/v1/vehicles?includeArchived=true|false`
- `POST /api/v1/vehicles`
- `PATCH /api/v1/vehicles/{vehicleId}`
- `DELETE /api/v1/vehicles/{vehicleId}` — archives; never deletes history.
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

Every reading is append-only with `manual` provenance and its own timestamp. Measurements more than five minutes ahead of server time are rejected. The first successfully stored accepted value at a timestamp is authoritative; a different mileage at that exact timestamp is stored as `needs_review`. Exact repeated submissions are idempotent: the existing row is returned with HTTP `200` and `meta.duplicate=true` instead of adding history. A new row returns `201` and `meta.duplicate=false`. Legitimate historical values between accepted neighbors remain accepted; chronology conflicts are preserved as `needs_review` and excluded from the latest applicable reading.

## BMW CarData and telemetry

- `GET /api/v1/bmw/connections` — safe owner-scoped connection status; no credentials or external account identifier.
- `POST /api/v1/bmw/connections` — body `{ vehicleId }`; creates/reuses the deterministic mock and queues a snapshot.
- `POST /api/v1/bmw/connections/{connectionId}/sync` — body `{ vehicleId }`; owner-scoped, rate-limited, and coalesced.
- `POST /api/v1/bmw/connections/{connectionId}/disconnect` — clears credentials/stops future work while preserving normalized history.
- `POST /api/v1/bmw/authorize` — body `{ vehicleId }`; starts personal device authorization only after the local exact-owner feature gate.
- `POST /api/v1/bmw/authorize/{attemptId}/poll` — respects provider interval/state; returns pending status or PRIMARY mapping choices, never tokens.
- `POST /api/v1/bmw/authorize/{attemptId}/link` — body `{ vehicleId, vin, allowCreateContainer }`; verifies exact stored vehicle VIN and PRIMARY mapping, reuses a compatible container, and creates one only after explicit consent.
- `GET /api/v1/vehicles/{vehicleId}/telemetry` — latest allowlisted measurements for that owner/vehicle; a foreign or unknown vehicle returns an empty collection.

All responses are private/no-store. Personal endpoints fail with `403 personal_bmw_disabled` unless local development, provider selection, complete server-only configuration, and exact owner email all agree. Administrator role is not a bypass. The browser never calls BMW. Device authorization start, token polling, PRIMARY mapping and container inspection/creation run server-side inside these web routes; REST snapshots, MQTT streaming, token refresh and all telemetry writes run in the worker through a separately privileged database role. The Overview page reads normalized data server-side and its automatic refresh performs no provider request.

## Status behavior

- `400` invalid input/invitation
- `401` missing or invalid authenticated session
- `403` missing administrator permission, invalid mutation Origin, blocked public signup, or disabled personal BMW gate
- `404` resource unavailable within the current tenant (does not disclose cross-tenant existence)
- `409` invitation registration finalization conflict
- `429` rate limited

No endpoint accepts `ownerId`, application role, or vehicle membership from a client. Client-supplied `x-real-ip` is ignored. Forwarded IP interpretation is disabled unless an explicitly reviewed proxy CIDR configuration is enabled and the origin is network-restricted to that proxy.
