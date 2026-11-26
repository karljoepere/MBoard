# BMW CarData integration

## Implementation status and boundaries (2026-11-27)

Milestone 3 implements a deterministic mock and a disabled-by-default personal adapter behind one provider interface. The personal path is restricted to local development, requires an exact configured owner email, and cannot be enabled by application administrator status. Device authorization, REST snapshots, refresh-token compare-and-swap, MQTT 5 streaming, leases/fencing, normalization, retention, and UI status are implemented and covered only by synthetic tests. MBoard made no live BMW request during implementation; live authorization, refresh, reconnect, quotas, descriptor availability, and displayed values remain unverified.

Credentials use versioned AES-256-GCM envelopes with a random 96-bit nonce and owner/connection/credential-kind additional authenticated data. Keys stay outside PostgreSQL. Unknown descriptors, location fields, oversized responses, arbitrary structured values, wrong VIN/topics, invalid units, and implausible values are rejected or quarantined. Raw storage contains only the allowlisted normalized envelope and expires after 30 days; sync records expire after 90 days. Normalized history is retained separately.

## Prior feasibility evidence (2026-11-26)
Windows Python diagnostic v2 succeeded: OAuth device code PKCE, REST mappings HTTP 200, container creation HTTP 201, telematicData HTTP 200; MQTT 5 TLS connection/subscription accepted, keepalive 30s and >22 min connection observed. V1 disconnected ~15s, cause unknown. Real drive 10 messages, 5 unique payloads, duplicate pairs. Odometer +9 km, fuel decreased 29 (REST, unit null) to 27 L (MQTT explicit l), range 243 to 226 km. Two batches 18m29s apart, ~3–5s delivery after measurement; no intervening telemetry. Not proof of exact trip duration or universal start/end update cadence. REST battery 12.26 V, CBS distance 16000 unit null, older than odometer; fuel percent and battery SOC null. No confirmed DTC or other metrics. The test scripts are reference only, not production credentials or daemon. Raw logs not included. Synthetic protocol fixtures use fake identifiers and values. Personal actual snapshot is local-only private file.

## Official sources (verified 2026-11-27; recheck before live use)
- Customer portal https://bmw-cardata.bmwgroup.com/customer/public/ — free for personal use only.
- API/streaming guides https://bmw-cardata.bmwgroup.com/customer/public/api-documentation
- API specification https://bmw-cardata.bmwgroup.com/customer/public/api-specification
- Catalogue https://www.bmw.ee/et-ee/mybmw/public/cardata-telematic-catalogue
- Third-party portal docs https://bmw-cardata.bmwgroup.com/thirdparty/public/car-data/technical-configuration/api-documentation

**Rollout gate:** personal test does not authorize other people's BMW data in shared hosted service. Obtain BMW confirmation/appropriate third-party registration and terms, consent, data protection requirements and price before friend-connected beta or commercial use. Feature flag personal connection for owner's explicitly authorized account only. Manual use for invited users remains possible after security/privacy checks. No assumption one free client per user avoids terms. Provider abstraction supports future authorized third-party adapter.

## Tested requests
AUTH `https://customer.bmwgroup.com/gcdm/oauth`; POST `/device/code` form client_id, response_type=device_code, scope `authenticate_user openid cardata:streaming:read cardata:api:read`, random PKCE verifier SHA256 S256 challenge. Server provides user_code, verification_uri, device_code, interval, expires_in. User confirms BMW browser page; poll POST `/token` with client_id, device_code, grant_type `urn:ietf:params:oauth:grant-type:device_code`, code_verifier. Respect pending, slow_down, expiry, cancellation and timeout. No BMW password collected. Access token is the REST bearer and ID token is the MQTT password. The current guide states one-hour access/ID tokens and two-week refresh tokens with iterative refresh-token rotation. MBoard stores each expiry, uses a database token-version compare-and-swap, and requires reauthorization on `invalid_grant`; this behavior is synthetic-tested but not live-validated.

REST base `https://api-cardata.bmwgroup.com`; `x-version: v1`, Bearer access token. GET `/customers/vehicles/mappings`, GET `/customers/containers`, POST `/customers/containers` name/purpose/technicalDescriptors, GET `/customers/vehicles/{vin}/telematicData?containerId=...`. The current personal guide documents 50 REST calls per day resetting at 00:00 UTC and at most 10 containers. MBoard reuses a compatible container, requires an explicit checkbox before creating one, rate-limits/coalesces manual sync, bounds retries, and honors `Retry-After`. Reconnect and periodic reconciliation share a durable six-hour cooldown, limiting automatic snapshots to at most four per day per linked vehicle. A snapshot is not treated as a vehicle wake-up guarantee.

MQTT host `customer.streaming-cardata.bmwgroup.com:9000`, TLS certificate verification, MQTT 5, username stream GCID, password ID token, subscription tested `GCID/VIN`, QoS 0, keepalive 30s. One active connection per BMW account, multiple topics only if verified. Store lease per connection, avoid reconnect storms (v2 65s wait; confirm official limits, use jitter/exponential backoff and permanent-auth failure stop). Refresh before expiry, controlled disconnect/reconnect, graceful shutdown. No guarantee replay; REST fallback. Handle SUBACK failure separately; broker connected != fresh vehicle data. Validate envelope VIN and account against expected mapping before ingestion. Parse `data` per descriptor, not full replacement; REST `telematicData` shape. Normalize number strings vs numeric values, `l` -> liters; null unit only map if descriptor documented/verified. Preserve source/units and raw evidence under retention. Null values update availability metadata, not erase last known valid reading. Dedup normalized tuple vehicle/descriptor/measured_at/value/unit; also detect conflicting same-time values for review. Out-of-order samples cannot overwrite newer latest. Separate vehicle timestamp, BMW envelope timestamp, received_at. Manual readings separate audited records. No GPS data retained.

## Active descriptor registry (7 allowlisted)

- `vehicle.vehicle.travelledDistance` — km; also creates a separate BMW-provenance odometer reading.
- `vehicle.drivetrain.fuelSystem.remainingFuel` — litres; missing unit is inferred only for this previously observed descriptor.
- `vehicle.drivetrain.fuelSystem.level` — percent; null means unavailable, not zero.
- `vehicle.drivetrain.lastRemainingRange` — km.
- `vehicle.electricalSystem.battery.voltage` — volts.
- `vehicle.electricalSystem.battery.stateOfCharge` — percent; null means unavailable.
- `vehicle.status.serviceDistance.next` — value retained with canonical unit unknown; no maintenance meaning is inferred.

No GPS, tire, ignition, fault/DTC, OBD, or ECU descriptors are requested or persisted. Adding a descriptor requires a reviewed registry entry, unit/range/null tests, migration/data review where needed, and explicit product approval.

## Manual owner activation checklist

1. Confirm the current BMW personal guide, terms, endpoints, scopes, quotas, and descriptor catalogue; do not use this flow for another person's account.
2. Apply the model preflight and migration, add a unique worker password/URL, provision the worker role, and verify the mock path first.
3. Generate a 32-byte encryption key locally; configure its version plus the exact allowed owner email, personal client ID, and streaming username only in ignored server environment files.
4. Set `BMW_PROVIDER=personal` and `BMW_PERSONAL_ENABLED=true` in local development only. Start web and worker separately and confirm no credential/token appears in browser responses or logs.
5. From Settings, start device authorization and complete it on BMW's approved page. Confirm the exact PRIMARY VIN mapping. Reuse an active compatible container or deliberately approve creation.
6. Verify one REST snapshot, units, timestamps, source labels, stale/unavailable states, and odometer provenance against the vehicle display. Stop if data is surprising.
7. With explicit owner approval, perform a normal drive and verify one MQTT session, correct topic/VIN, start/end data behavior, duplicate handling, reconnect pacing, and REST reconciliation.
8. Keep the worker running across access/ID expiry and verify refresh rotation, MQTT reconnect, one session per GCID, and absence of excessive REST/connection attempts.
9. Disconnect in Settings and verify the worker stops, encrypted credentials are cleared, and normalized history remains. BMW currently has no verified personal revocation endpoint, so separately revoke authorization through BMW if available.

Record observed outcomes in `docs/PROGRESS.md`. Never paste live tokens, VINs, payloads, or credentials into source, tests, issues, screenshots, or logs.

## Owner-assisted onboarding (agreed 26 Nov 2026)
Initial beta onboarding is admin-assisted, not a full self-service BMW integration wizard. An invited user can have a manual vehicle without CarData. Once provider permissions are explicitly confirmed for hosted friends, admin may initiate a short-lived, single-use setup request bound to the intended user and vehicle; the friend signs into their own MBoard account and confirms BMW authorization themselves in BMW's browser UI. The worker stores encrypted provider credentials scoped to that user, checks mappings, requires the owner to confirm the vehicle, and starts only the authorized account connection. Admin sees setup status/redacted errors, not BMW passwords, tokens or private telemetry. No credential sharing, impersonation, or importing another user's OAuth token from admin clipboard. Owner can disconnect/revoke; failed/expired requests must be discarded and retried. Until the BMW gate is cleared, do not implement or enable this hosted friend flow beyond a mock/admin help state. Admin-assisted setup does not change BMW's licensing requirements. Owner personal authorization flow remains the first actual implementation.
