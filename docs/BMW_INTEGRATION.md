# BMW CarData integration

## Evidence and boundaries (2026-11-26)
Windows Python diagnostic v2 succeeded: OAuth device code PKCE, REST mappings HTTP 200, container creation HTTP 201, telematicData HTTP 200; MQTT 5 TLS connection/subscription accepted, keepalive 30s and >22 min connection observed. V1 disconnected ~15s, cause unknown. Real drive 10 messages, 5 unique payloads, duplicate pairs. Odometer +9 km, fuel decreased 29 (REST, unit null) to 27 L (MQTT explicit l), range 243 to 226 km. Two batches 18m29s apart, ~3–5s delivery after measurement; no intervening telemetry. Not proof of exact trip duration or universal start/end update cadence. REST battery 12.26 V, CBS distance 16000 unit null, older than odometer; fuel percent and battery SOC null. No confirmed DTC or other metrics. The test scripts are reference only, not production credentials or daemon. Raw logs not included. Synthetic protocol fixtures use fake identifiers and values. Personal actual snapshot is local-only private file.

## Official sources (recheck before implementation)
- Customer portal https://bmw-cardata.bmwgroup.com/customer/public/ — free for personal use only.
- API/streaming guides https://bmw-cardata.bmwgroup.com/customer/public/api-documentation
- API specification https://bmw-cardata.bmwgroup.com/customer/public/api-specification
- Catalogue https://www.bmw.ee/et-ee/mybmw/public/cardata-telematic-catalogue
- Third-party portal docs https://bmw-cardata.bmwgroup.com/thirdparty/public/car-data/technical-configuration/api-documentation

**Rollout gate:** personal test does not authorize other people's BMW data in shared hosted service. Obtain BMW confirmation/appropriate third-party registration and terms, consent, data protection requirements and price before friend-connected beta or commercial use. Feature flag personal connection for owner's explicitly authorized account only. Manual use for invited users remains possible after security/privacy checks. No assumption one free client per user avoids terms. Provider abstraction supports future authorized third-party adapter.

## Tested requests
AUTH `https://customer.bmwgroup.com/gcdm/oauth`; POST `/device/code` form client_id, response_type=device_code, scope `authenticate_user openid cardata:streaming:read cardata:api:read`, random PKCE verifier SHA256 S256 challenge. Server provides user_code, verification_uri, device_code, interval, expires_in. User confirms BMW browser page; poll POST `/token` with client_id, device_code, grant_type `urn:ietf:params:oauth:grant-type:device_code`, code_verifier. Respect pending, slow_down, expiry, cancellation and timeout. No BMW password collected. Access token bearer for REST, ID token MQTT password as verified in v2. Refresh grant and token rotation must be tested with actual BMW docs before production; store expiry per token, do not assume fixed TTL. Single refresh lock and atomic token rotation, backoff/re-auth on invalid grant. Keep device codes server side transient; never log tokens; browser receives only user-facing code and verification URL.

REST base `https://api-cardata.bmwgroup.com`; `x-version: v1`, Bearer access token. GET `/customers/vehicles/mappings`, GET `/customers/containers`, POST `/customers/containers` name/purpose/technicalDescriptors, GET `/customers/vehicles/{vin}/telematicData?containerId=...`. Reuse container, no uncontrolled creation. Owner selects verified mapped VIN. Verify current endpoint quotas and consent, container lifecycle and image endpoint in docs; no assumed unlimited requests. Initial snapshot, reconcile after reconnect and periodic bounded refresh (proposed hourly only if allowed); sync now rate-limited/coalesced, respect 429 Retry-After. Snapshot not a vehicle wake-up guarantee.

MQTT host `customer.streaming-cardata.bmwgroup.com:9000`, TLS certificate verification, MQTT 5, username stream GCID, password ID token, subscription tested `GCID/VIN`, QoS 0, keepalive 30s. One active connection per BMW account, multiple topics only if verified. Store lease per connection, avoid reconnect storms (v2 65s wait; confirm official limits, use jitter/exponential backoff and permanent-auth failure stop). Refresh before expiry, controlled disconnect/reconnect, graceful shutdown. No guarantee replay; REST fallback. Handle SUBACK failure separately; broker connected != fresh vehicle data. Validate envelope VIN and account against expected mapping before ingestion. Parse `data` per descriptor, not full replacement; REST `telematicData` shape. Normalize number strings vs numeric values, `l` -> liters; null unit only map if descriptor documented/verified. Preserve source/units and raw evidence under retention. Null values update availability metadata, not erase last known valid reading. Dedup normalized tuple vehicle/descriptor/measured_at/value/unit; also detect conflicting same-time values for review. Out-of-order samples cannot overwrite newer latest. Separate vehicle timestamp, BMW envelope timestamp, received_at. Manual readings separate audited records. No GPS data retained.

## Descriptor registry (34 configured)
Confirmed: vehicle.vehicle.travelledDistance; vehicle.drivetrain.fuelSystem.remainingFuel; vehicle.drivetrain.lastRemainingRange; vehicle.electricalSystem.battery.voltage; vehicle.status.serviceDistance.next (unit unconfirmed). REST null: vehicle.drivetrain.fuelSystem.level; vehicle.electricalSystem.battery.stateOfCharge. Others selected, not observed:
- vehicle.trip.segment.end.travelledDistance
- vehicle.trip.segment.end.time
- vehicle.vehicle.averageWeeklyDistanceShortTerm
- vehicle.vehicle.averageWeeklyDistanceLongTerm
- vehicle.vehicle.avgSpeed
- vehicle.cabin.infotainment.navigation.remainingRange
- vehicle.drivetrain.internalCombustionEngine.engine.ect
- vehicle.status.serviceTime.inspectionDateLegal
- vehicle.status.conditionBasedServicesCount (count only, not detailed CBS)
- vehicle.electronicControlUnit.diagnosticTroubleCodes.raw
- vehicle.channel.teleservice.lastAutomaticServiceCallTime
- vehicle.channel.teleservice.lastTeleserviceReportTime
- vehicle.isMoving
- vehicle.drivetrain.engine.isActive
- vehicle.drivetrain.engine.isIgnitionOn
- vehicle.cabin.infotainment.displayUnit.distance
- vehicle.channel.ngtp.timeVehicle
- vehicle.channel.teleservice.status
- vehicle.vehicle.deepSleepModeActive
- vehicle.chassis.axle.row1.wheel.left.tire.pressure
- vehicle.chassis.axle.row1.wheel.right.tire.pressure
- vehicle.chassis.axle.row2.wheel.left.tire.pressure
- vehicle.chassis.axle.row2.wheel.right.tire.pressure
- vehicle.chassis.axle.row1.wheel.left.tire.temperature
- vehicle.chassis.axle.row1.wheel.right.tire.temperature
- vehicle.chassis.axle.row2.wheel.left.tire.temperature
- vehicle.chassis.axle.row2.wheel.right.tire.temperature

Verify descriptor spelling/semantics and opt-in list against catalogue; do not activate unnecessary tire metrics in production because UI explicitly excludes them. Ignition/engine descriptors may be ambiguously described; don't infer without validation. Fault data conditional, no scan/health claims. DTC count/presence cannot be inferred from absent data. Do not fetch location. Keep provider capabilities per vehicle, not hardcoded F87 only. Test live locally with explicit owner approval; mock default.

## Owner-assisted onboarding (agreed 26 Nov 2026)
Initial beta onboarding is admin-assisted, not a full self-service BMW integration wizard. An invited user can have a manual vehicle without CarData. Once provider permissions are explicitly confirmed for hosted friends, admin may initiate a short-lived, single-use setup request bound to the intended user and vehicle; the friend signs into their own MBoard account and confirms BMW authorization themselves in BMW's browser UI. The worker stores encrypted provider credentials scoped to that user, checks mappings, requires the owner to confirm the vehicle, and starts only the authorized account connection. Admin sees setup status/redacted errors, not BMW passwords, tokens or private telemetry. No credential sharing, impersonation, or importing another user's OAuth token from admin clipboard. Owner can disconnect/revoke; failed/expired requests must be discarded and retried. Until the BMW gate is cleared, do not implement or enable this hosted friend flow beyond a mock/admin help state. Admin-assisted setup does not change BMW's licensing requirements. Owner personal authorization flow remains the first actual implementation.
