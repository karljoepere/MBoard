# BMW CarData integration

## Implementation status and boundaries (2026-11-28)

Milestone 3 implements a deterministic mock and a disabled-by-default personal adapter behind one provider interface. The personal path is restricted to local development, requires an exact configured owner email, and cannot be enabled by application administrator status. Device authorization, REST snapshots, refresh-token compare-and-swap, MQTT 5 streaming, leases/fencing, normalization, retention, and UI status are implemented and covered by synthetic tests. Codex and automated tests make no live BMW requests.

## Owner-only live acceptance (2026-11-28)

The owner explicitly enabled and manually exercised the local personal adapter. Device authorization/token acquisition, PRIMARY mapping, documented container list/detail inspection, reuse of an existing compatible active container without creation, linking, an initial REST snapshot, MQTT connection/subscription, real-drive ingestion, automatic token refresh, MQTT resubscription, graceful worker shutdown, and local disconnect succeeded. REST recorded odometer 83,972 km, remaining fuel 15 L, remaining range 119 km, and stale battery voltage 12.26 V while unavailable fuel percentage/battery state of charge stayed unknown. After the drive, MQTT recorded odometer 83,978 km, fuel 13 L, range 101 km, and latest measurement time 2026-11-28 12:09:31 UTC; newer MQTT fields kept MQTT provenance while the older battery value retained its REST provenance/time. The last successful REST synchronization remained 2026-11-28 11:45:22.550 UTC.

Refresh advanced the stored token generation from 2 to 3, advanced access/ID expiries, and returned the connection to ready/subscribed without an observed worker error. After the worker was stopped, local disconnect set the connection to disconnected/stopped, disabled live access, cleared all three encrypted token columns and the lease, preserved the canonical BMW odometer reading, and retained 12 telemetry samples.

This does not verify a drive after refresh, remote BMW authorization revocation, before/after telemetry row-count behavior, or disconnect racing active ingestion. Disconnect was exercised only after worker shutdown. It authorizes neither production nor hosted/multi-user personal BMW access.

Credentials use versioned AES-256-GCM envelopes with a random 96-bit nonce and owner/connection/credential-kind additional authenticated data. Keys stay outside PostgreSQL. Unknown descriptors, location fields, oversized responses, arbitrary structured values, wrong VIN/topics, invalid units, and implausible values are rejected or quarantined. Raw storage contains only the allowlisted normalized envelope and expires after 30 days; sync records expire after 90 days. Normalized history is retained separately.

The corrected REST parser accepts the official and owner-observed descriptor-keyed `telematicData` object. Each key is the technical descriptor and each value is a strict `{ value, unit, timestamp }` record; the obsolete array assumption is rejected. The MQTT parser accepts the owner-observed descriptor-keyed `data` object, validates the broker topic as `GCID/VIN`, and separately requires the payload `topic` to equal the VIN. `entityId` is ignored because its semantics have not been verified. Numeric strings (REST) and numbers (MQTT), explicit null values, null units where descriptor policy allows them, and null source timestamps are handled without manufacturing a timestamp. Source measurement time, provider-envelope time, and local receipt time remain separate. Unknown/location-only and empty responses are not valid snapshots.

Container compatibility follows the personal OpenAPI's two-step protocol. `GET /customers/containers` is parsed as `ContainerListDto`; its `ContainerDto` entries contain identity/metadata and the documented `ACTIVE` or `DELETED` state, but no descriptors. MBoard requests `GET /customers/containers/{containerId}` for each active candidate and accepts compatibility only after `ContainerDetailsDto` returns the same identity, `ACTIVE` state, and all seven allowlisted `technicalDescriptors`. Deleted containers are never candidates. Every detail GET reserves the same durable REST budget as other requests. A failed, quota-blocked, malformed, identity-mismatched or state-mismatched detail inspection blocks creation rather than treating the candidate as incompatible. Only a complete readable inspection can conclude that descriptors are genuinely missing or clear an uncertain-creation reconciliation marker.

The earlier owner-run Python diagnostic observed remaining range in both REST and MQTT, and the owner-only MBoard acceptance subsequently confirmed it through both transports. Milestone 4 removed the provisional generic 24-hour Overview stale marker: each value shows its neutral age and absolute Europe/Tallinn measurement time, and a separate connection health (live requires `ready`, stream `subscribed` and a lease valid against PostgreSQL `now()`) is shown with the last successful REST synchronization. Overview never presents a value whose latest source timestamp also has a conflicting sample, and quarantined/unavailable reports never erase the last valid value. After disconnect the retained link's provider mode selects the historical partition, stated once in the Overview status line. See ADR-014.

## Prior feasibility evidence (2026-11-26)
Windows Python diagnostic v2 succeeded: OAuth device code PKCE, REST mappings HTTP 200, container creation HTTP 201, telematicData HTTP 200; MQTT 5 TLS connection/subscription accepted, keepalive 30s and >22 min connection observed. V1 disconnected ~15s, cause unknown. Real drive 10 messages, 5 unique payloads, duplicate pairs. Odometer +9 km, fuel decreased 29 (REST, unit null) to 27 L (MQTT explicit l), range 243 to 226 km. Two batches 18m29s apart, ~3–5s delivery after measurement; no intervening telemetry. Not proof of exact trip duration or universal start/end update cadence. REST battery 12.26 V, CBS distance 16000 unit null, older than odometer; fuel percent and battery SOC null. No confirmed DTC or other metrics. The test scripts are reference only, not production credentials or daemon. Raw logs not included. Synthetic protocol fixtures use fake identifiers and values. Personal actual snapshot is local-only private file.

## Official sources (verified 2026-11-27; recheck before live use)
- Customer portal https://bmw-cardata.bmwgroup.com/customer/public/ — free for personal use only.
- API/streaming guides https://bmw-cardata.bmwgroup.com/customer/public/api-documentation
- API specification https://bmw-cardata.bmwgroup.com/customer/public/api-specification
- Machine-readable personal OpenAPI https://bmw-cardata.bmwgroup.com/customer/public/assets/swagger/swagger-customer-api-v1.json
- Catalogue https://www.bmw.ee/et-ee/mybmw/public/cardata-telematic-catalogue
- Third-party portal docs https://bmw-cardata.bmwgroup.com/thirdparty/public/car-data/technical-configuration/api-documentation

**Rollout gate:** personal test does not authorize other people's BMW data in shared hosted service. Obtain BMW confirmation/appropriate third-party registration and terms, consent, data protection requirements and price before friend-connected beta or commercial use. Feature flag personal connection for owner's explicitly authorized account only. Manual use for invited users remains possible after security/privacy checks. No assumption one free client per user avoids terms. Provider abstraction supports future authorized third-party adapter.

## Tested requests
AUTH `https://customer.bmwgroup.com/gcdm/oauth`; POST `/device/code` form client_id, response_type=device_code, scope `authenticate_user openid cardata:streaming:read cardata:api:read`, random PKCE verifier SHA256 S256 challenge. Server provides user_code, verification_uri, device_code, interval, expires_in. User confirms BMW browser page; poll POST `/token` with client_id, device_code, grant_type `urn:ietf:params:oauth:grant-type:device_code`, code_verifier. Respect pending, slow_down, expiry, cancellation and timeout. No BMW password collected. Access token is the REST bearer and ID token is the MQTT password. The current guide states one-hour access/ID tokens and two-week refresh tokens with iterative refresh-token rotation. MBoard stores each expiry, uses a database token-version compare-and-swap, and requires reauthorization on `invalid_grant`; automatic owner-only refresh and MQTT resubscription were live-observed once, while failure and reauthorization paths remain synthetic-only.

REST base `https://api-cardata.bmwgroup.com`; `x-version: v1`, Bearer access token. GET `/customers/vehicles/mappings`, GET `/customers/containers`, GET `/customers/containers/{containerId}`, POST `/customers/containers` name/purpose/technicalDescriptors, GET `/customers/vehicles/{vin}/telematicData?containerId=...`. The current personal guide documents a shared limit of 50 REST calls per UTC day, resetting at 00:00 UTC, and at most 10 containers. MBoard atomically reserves every applicable mapping, container-list, container-detail and snapshot request in PostgreSQL before transport, refuses request 51, starts a new durable window only at the UTC boundary, and never shortens `Retry-After`. Browser and worker processes therefore share one local budget. Requests made outside MBoard can still consume BMW's provider-side allowance and are not visible to this counter. MBoard reuses a compatible container and requires explicit approval before creation. An ambiguous POST outcome is durably marked and the next submission performs inspection only; failed inspection retains that marker, and a potentially successful POST is never blindly repeated. Expiring refresh/container claims serialize transport without holding a database transaction open. Reconnect and periodic reconciliation share a durable six-hour cooldown, limiting automatic snapshots to at most four per day per linked vehicle. A snapshot is not treated as a vehicle wake-up guarantee.

MQTT host `customer.streaming-cardata.bmwgroup.com:9000`, TLS certificate verification, MQTT 5, username stream GCID, password ID token, subscription tested `GCID/VIN`, QoS 0, keepalive 30s. One active connection per BMW account, multiple topics only if verified. Store one uniquely identified stream-session lease per connection; REST jobs use a separate fenced claim and never replace that stream generation. Reconnect waits at least 65 seconds and then uses bounded positive jitter/exponential backoff; permanent authorization failure stops the session. Startup, shutdown, SUBACK, close, offline, broker disconnect, queue and processing failures are bounded and explicit. Successful persisted refresh, subscription/reconnection, and at-most-once-per-minute meaningful ingestion summaries are logged without credentials, VINs, account identifiers, raw payloads, or connection identifiers. Broker subscription state remains separate from `lastMeasurementAt`, because connectivity does not prove fresh vehicle data. No replay is assumed; REST is the fallback. The parser accepts the documented/locally observed VIN envelope plus `data` descriptor entries, requires every field measurement to carry its own timestamp, and does not substitute the envelope timestamp. Validate envelope VIN and account against the configured identity before ingestion. Normalize number strings vs numeric values, `l` -> liters; null unit only map if descriptor documented/verified. Preserve source/units and reduced raw evidence under retention. Null values update availability metadata, not erase last known valid reading. Dedup normalized tuple vehicle/mode/descriptor/measured_at/value/unit; also detect conflicting same-time values for review. Out-of-order samples cannot overwrite newer latest. Separate vehicle timestamp, BMW envelope timestamp, received_at. Manual readings remain separate audited records; mock data never enters canonical odometer history. No GPS data is retained.

## Approved product registry (11 supported; 7 live-request verified)

- `vehicle.vehicle.travelledDistance` — km; also creates a separate BMW-provenance odometer reading.
- `vehicle.drivetrain.fuelSystem.remainingFuel` — litres; missing unit is inferred only for this previously observed descriptor.
- `vehicle.drivetrain.fuelSystem.level` — percent; null means unavailable, not zero.
- `vehicle.drivetrain.lastRemainingRange` — km.
- `vehicle.electricalSystem.battery.voltage` — volts.
- `vehicle.electricalSystem.battery.stateOfCharge` — percent; null means unavailable.
- `vehicle.status.serviceDistance.next` — value retained with canonical unit unknown; no maintenance meaning is inferred.

The four additional owner-approved candidates are typed and persisted when received, but are **not** sent in live container requests until exact personal-API support is authoritatively verified:

- `vehicle.electricalSystem.battery.serviceDemand.replace` — bounded original BMW status code. Public documentation confirms the descriptor name, but no code-to-meaning mapping was verified; every code therefore displays as an unknown BMW code, never as battery health or SOC.
- `vehicle.status.conditionBasedServices` — only MBoard's bounded canonical schema version 1 is accepted (unique service type, original status, optional distance/unit, month precision, and per-item source timestamp). The provider wire representation is unverified, so arbitrary BMW objects are quarantined rather than guessed.
- `vehicle.vehicle.averageWeeklyDistanceShortTerm`
- `vehicle.vehicle.averageWeeklyDistanceLongTerm` — independent values, original units, and timestamps are preserved; their windows and units are not inferred and no forecasts are produced.

Optional candidates never make the seven core measurements fail, do not force container replacement, and do not trigger live discovery. Existing compatible containers are reused. A replacement/additional container always requires owner approval and MBoard never deletes BMW containers automatically. Battery condition, voltage, and SOC appear together in a compact secondary Overview section. CBS remains supplemental to user-defined schedules and never creates schedules, events, resets, warnings, or notifications.

No GPS/location, coolant temperature, DTC/fault memory, Check Control, door/window/lock, ignition/engine-running, tire pressure/temperature, OBFCM lifetime fuel, OBD, ECU, or other unapproved descriptors are requested or persisted.

## Local worker setup

The local development and test worker roles are provisioned with separate generated credentials. Ignored environment files contain dedicated worker URLs and a valid AES-256 keyring; existing valid key material is preserved. `pnpm local:provision-worker-env` is narrowly scoped and prints no values, `pnpm db:provision-worker` provisions the development login, and `pnpm db:verify-worker` verifies role/database identity and confirms the worker cannot update vehicles. The checked local safety state remains `BMW_PROVIDER=mock` and `BMW_PERSONAL_ENABLED=false`. A development startup/shutdown smoke test completed without creating a connection or changing persistent records.

## Manual owner activation checklist

1. Confirm the current BMW personal guide, terms, endpoints, scopes, quotas, and descriptor catalogue; do not use this flow for another person's account.
2. Re-run `pnpm db:verify-worker` and the mock smoke path; local worker credentials and encryption keyring are already provisioned.
3. Configure only the exact allowed owner email, personal client ID, and BMW-provided streaming username (`BMW_STREAMING_USERNAME`) in ignored server environment files. Never copy values from `private/` into source or logs.
4. Set `BMW_PROVIDER=personal` and `BMW_PERSONAL_ENABLED=true` in local development or, since M12a, in the owner's production `.env.production` only (never under `APP_ENV=test`). Start web and worker separately and confirm no credential/token appears in browser responses or logs.
5. From Settings, start device authorization and complete it on BMW's approved page. Confirm the exact PRIMARY VIN mapping. Reuse an active compatible container or deliberately approve creation.
6. Verify one REST snapshot, units, timestamps, source labels, stale/unavailable states, and odometer provenance against the vehicle display. Stop if data is surprising.
7. With explicit owner approval, perform a normal drive and verify one MQTT session, correct topic/VIN, start/end data behavior, duplicate handling, reconnect pacing, and REST reconciliation.
8. Keep the worker running across access/ID expiry and verify refresh rotation, MQTT reconnect, one session per GCID, and absence of excessive REST/connection attempts.
9. Disconnect in Settings and verify the worker stops, encrypted credentials are cleared, and normalized history remains. BMW currently has no verified personal revocation endpoint, so separately revoke authorization through BMW if available.

Record observed outcomes in `docs/PROGRESS.md`. Never paste live tokens, VINs, payloads, or credentials into source, tests, issues, screenshots, or logs.

## CarData archive upload (Milestone 10a)

The MyBMW portal (BMW CarData) lets the owner download an archive `BMW-CarData-KeyList_<VIN>_<dd-mm-yyyy>.xml`. MBoard reads it from an owner upload only; no BMW request is made (ADR-022).

- Format (verified on the owner's archive in the web chat, 6 Dec 2026; no owner data is in the repository): root `<customerArchiveContent keyListFileName lang vin requestDate unitOfLength>`; `<basicVehicleData dataCategory="BASIC_DATA">` with repeated `<telematicValue><name>…</name><value>…</value></telematicValue>`; `<vehicleImage>` with a base64 PNG (1000 × 600, RGBA, transparent background) wrapped over many lines; other sections (`casaContractDetailsDataList`, `telematicValueList` for VEHICLE_STATUS, USAGE_BASED, EVENTS and others, `logoURL`, `telematicCatalogName`) hold telemetry including the GPS position, fault memory, CBS messages, contracts and the service partner.
- Read: the root `vin` (must equal the vehicle's VIN), and from basic data Brand, Model name, Development series, Model key, Body type, Number of doors, Steering, Headunit, Navigation system, Sun roof, Engine, Drive train, Propulsion type, Colour description, Colour code raw, Construction date and List of optional equipment; and the vehicle image.
- Deliberately ignored: Country code (the current market, not a factory fact), Activation status of the installed SIM card, Series, every other basic-data name, and every other section. They are never stored, logged or returned; the uploaded file is not kept.
- Hardening: 5 MB limit while streaming, invalid UTF-8 and any `<!DOCTYPE`/`<!ENTITY` refused before parsing, `fast-xml-parser@5.12.2` with entity processing off (only the five XML built-ins are decoded by MBoard), strict base64 and the M5b image pipeline for the render.
- Live endpoints for basic data and the vehicle image exist in BMW CarData but are not used yet; a live fetch for connected vehicles comes before a friends beta and needs a separate live-request authorization.

## Owner-assisted onboarding (agreed 26 Nov 2026)
Initial beta onboarding is admin-assisted, not a full self-service BMW integration wizard. An invited user can have a manual vehicle without CarData. Once provider permissions are explicitly confirmed for hosted friends, admin may initiate a short-lived, single-use setup request bound to the intended user and vehicle; the friend signs into their own MBoard account and confirms BMW authorization themselves in BMW's browser UI. The worker stores encrypted provider credentials scoped to that user, checks mappings, requires the owner to confirm the vehicle, and starts only the authorized account connection. Admin sees setup status/redacted errors, not BMW passwords, tokens or private telemetry. No credential sharing, impersonation, or importing another user's OAuth token from admin clipboard. Owner can disconnect/revoke; failed/expired requests must be discarded and retried. Until the BMW gate is cleared, do not implement or enable this hosted friend flow beyond a mock/admin help state. Admin-assisted setup does not change BMW's licensing requirements. Owner personal authorization flow remains the first actual implementation.

## Hosted personal mode (Milestone 12a, ADR-026)

Personal BMW mode is owner-only, local development or the owner's production server, disabled by default, explicit configuration, separate authorization for each live action. The web (`apps/web/lib/server/env.ts`) and the worker (`apps/worker/src/index.ts`) refuse it only under `APP_ENV=test`; both still require `BMW_PROVIDER=personal`, every personal field and the exact, constant-time match of the signed-in owner's email with `BMW_ALLOWED_OWNER_EMAIL`. The production settings are generated with `BMW_PROVIDER=mock` and `BMW_PERSONAL_ENABLED=false`.

- **After the data move** the owner's local copy never connects to BMW again (`docs/DEPLOYMENT.md` step 15). The transferred connection is disconnected; production has its own keyring (the development keyring is never copied). Reconnecting from production Settings is a separate, explicit owner action (step 16).
- **Re-authorization across keyrings needs no SQL.** `packages/db/src/bmw-reauthorization.integration.test.ts` (synthetic owner, mock transport) authorizes, links and ingests a snapshot under a development keyring, disconnects, then authorizes the same link under a production keyring with the same version number and new key bytes: the old ciphertext no longer decrypts, all five credential columns decrypt with the new keyring, the authorization attempts keep no encrypted codes, the stream is ready for the owner-gate hash of the same email, the link is enabled and the telemetry and odometer history are unchanged.
- **Friends (M13, recorded only):** the owner decided on 14 Dec 2026 not to ask BMW for permission and accepts the risk; per-user client IDs, BMW enabled per person and a one-step disable. Until M13 hosted friend connections remain prohibited (AGENTS.md).

## Failure handling (Milestone 12f, ADR-030)

Where this section and an older one differ, this one applies.

**Token refresh** (`apps/worker/src/bmw-tokens.ts`). Tokens are renewed 10 minutes before they end.

| What BMW's token endpoint does | Connection | Next |
| --- | --- | --- |
| Answers with new tokens | `ready` | Stored in one step (compare-and-swap on the token version); planned reconnect of the stream |
| `invalid_grant`, `400`, `401` | `reauthorization_required`, code `invalid_grant` | The owner signs in again |
| Answers for another account | `reauthorization_required`, code `account_mismatch` | The owner signs in again |
| Doesn't answer, `429`, `5xx`, unreadable answer | stays `ready`, code `token_refresh_failing`, `token_refresh_failing_since` set | The stored tokens stay; tried again after 1, 2, 5, 10, then every 15 minutes, or later if `Retry-After` says so (one day at most) |

While renewing fails, the stream runs on until its token ends, and syncs wait without using up their attempts. Two refreshes of one connection at the same time are not an error: the second looks again after a minute.

**A lost answer.** BMW's refresh token works once. If BMW used it up and the answer never arrived, the next try gets `invalid_grant` and the connection ends in `reauthorization_required`. MBoard can't see this earlier, so an outage can still cost a new sign-in, but only in this case.

**Stream** (`apps/worker/src/bmw-stream.ts`). MQTT.js 5 puts the reason of a refused login in `error.code`, and of a refused subscription only in `error.packet.granted`. After a refusal the worker renews the tokens and tries once more; refused again, the connection becomes `reauthorization_required` with `stream_login_refused` or `stream_subscription_refused` and reconnecting stops. Other failures reconnect after at least 65 seconds, with longer pauses while they repeat. A planned reconnect, a received message or a connection of 10 minutes starts the count over. The 65 seconds also hold across a restart or a deploy (`last_stream_disconnected_at`).

**Messages.** One without a supported key is skipped. A malformed entry is set aside and the rest is stored. The worker logs the sums at most hourly (`mqtt_messages_skipped`), never a key or a value. A message for another VIN or topic ends the session. The packet size is limited in the connect options.

**Snapshot after an interruption.** After an unplanned end, or a gap of more than 3 minutes, a snapshot is requested, at most one an hour (24 a day, inside BMW's 50 requests). A snapshot that is already waiting isn't requested twice.

**Request limit.** "Sync now" with the 50 requests used up is accepted and runs after the next midnight UTC: 02:00 in Tallinn, 03:00 in summer. The page says so.

**Signing in.** The device code is requested before anything changes. The working connection keeps its state and tokens until the new ones are stored. The list of cars is loaded afterwards and can be loaded again without a new sign-in. An unanswered request while waiting for the approval counts as "still pending".

**One car per connection.** Linking a second car is refused (`409 bmw_connection_in_use`). To use the connection for another car, disconnect first. Each invited friend will have their own BMW account and connection (M13).

**No test contacts BMW.** `docs/TESTING.md`, "Milestone 12f", describes the guard. How BMW itself behaves in these cases is not verified.
