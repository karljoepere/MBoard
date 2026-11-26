# Internal HTTP API — Milestone 2

Base path: `/api/v1`. This is a same-origin internal API for the web application, not a public consumer API. JSON requests use `Content-Type: application/json`; successful payloads use `{ "data": ... }`; failures use `{ "error": { "code", "message", "issues?" } }`.

Authentication is the Better Auth HttpOnly session cookie. Vehicle ownership is never accepted from request bodies, query parameters, or headers. The server resolves the current user, refreshes their role from PostgreSQL, and passes only that trusted user ID into scoped repositories.

## Identity

### `POST /api/v1/auth/register`

Body: `{ email, name, password, token }`. Registers the exact intended invitation recipient. Password length is 12–128 characters. The opaque invitation token is hashed before lookup and never stored raw. Returns `201` with `{ email, verificationRequired: true }`.

The route applies a database-backed rate limit, atomically reserves an unexpired/unrevoked/unused invitation, invokes Better Auth's supported email signup, consumes the invitation once, and releases it on a normal failure. Direct `POST /api/auth/sign-up/email` calls without the server-only internal credential receive `403`.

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
  "nickname": "string (required)",
  "registrationNumber": "string|null",
  "vin": "17-character VIN|null",
  "model": "string|null",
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

Unknown values remain `null`; zero is valid where the domain permits it. Selection requires the same owner and a non-archived vehicle. Archiving the selected vehicle transactionally chooses the owner's next active vehicle or clears the preference.

## Manual odometer

- `GET /api/v1/vehicles/{vehicleId}/odometer-readings`
- `POST /api/v1/vehicles/{vehicleId}/odometer-readings` — body `{ km, measuredAt }`, where `km` is a non-negative integer and `measuredAt` is an offset-bearing ISO timestamp.

Every reading is appended with `manual` provenance and its own timestamp. A reading that decreases relative to the prior accepted observation or exceeds a later accepted observation is preserved with `needs_review`; it does not silently replace history or become the latest applicable reading.

## Status behavior

- `400` invalid input/invitation
- `401` missing or invalid authenticated session
- `403` missing administrator permission or blocked public signup
- `404` resource unavailable within the current tenant (does not disclose cross-tenant existence)
- `409` invitation registration finalization conflict
- `429` rate limited

No endpoint accepts `ownerId`, application role, or vehicle membership from a client.
