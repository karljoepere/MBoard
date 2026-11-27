import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid
} from "drizzle-orm/pg-core";

const utcTimestamp = (name: string) => timestamp(name, { mode: "date", withTimezone: true });

export const appRole = pgEnum("app_role", ["member", "administrator"]);
export const fuelType = pgEnum("fuel_type", ["gasoline", "diesel", "electric", "hybrid", "other"]);
export const odometerProvenance = pgEnum("odometer_provenance", ["manual", "bmw"]);
export const odometerReviewStatus = pgEnum("odometer_review_status", ["accepted", "needs_review"]);
export const bmwProviderMode = pgEnum("bmw_provider_mode", ["mock", "personal"]);
export const bmwConnectionStatus = pgEnum("bmw_connection_status", [
  "disabled",
  "authorization_pending",
  "mapping_required",
  "ready",
  "reauthorization_required",
  "disconnected",
  "error"
]);
export const bmwAuthorizationStatus = pgEnum("bmw_authorization_status", [
  "pending",
  "authorized",
  "linking",
  "linked",
  "denied",
  "expired",
  "cancelled",
  "failed"
]);
export const telemetrySource = pgEnum("telemetry_source", ["mock", "bmw_rest", "bmw_mqtt"]);
export const telemetryAvailabilityState = pgEnum("telemetry_availability_state", [
  "available",
  "unavailable",
  "quarantined",
  "conflict"
]);
export const bmwStreamStatus = pgEnum("bmw_stream_status", [
  "stopped",
  "connecting",
  "connected",
  "subscribed",
  "backoff",
  "authorization_failed",
  "error"
]);
export const syncRunKind = pgEnum("sync_run_kind", [
  "initial_snapshot",
  "manual_snapshot",
  "reconcile",
  "retention"
]);
export const syncRunStatus = pgEnum("sync_run_status", [
  "requested",
  "running",
  "succeeded",
  "failed",
  "coalesced",
  "cancelled"
]);

// Better Auth core schema. Property names intentionally follow its adapter contract.
export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    emailVerified: boolean("email_verified").default(false).notNull(),
    image: text("image"),
    role: appRole("role").default("member").notNull(),
    applicationAccessEnabled: boolean("application_access_enabled").default(false).notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    uniqueIndex("users_email_lower_unique").on(sql`lower(${table.email})`),
    check("users_email_normalized", sql`${table.email} = lower(btrim(${table.email}))`)
  ]
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    expiresAt: utcTimestamp("expires_at").notNull(),
    token: text("token").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" })
  },
  (table) => [
    unique("sessions_token_unique").on(table.token),
    index("sessions_user_id_idx").on(table.userId)
  ]
);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: utcTimestamp("access_token_expires_at"),
    refreshTokenExpiresAt: utcTimestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    unique("accounts_provider_account_unique").on(table.providerId, table.accountId),
    index("accounts_user_id_idx").on(table.userId)
  ]
);

export const verifications = pgTable(
  "verifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: utcTimestamp("expires_at").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [index("verifications_identifier_idx").on(table.identifier)]
);

export const userProfiles = pgTable("user_profiles", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  locale: text("locale").default("en-GB").notNull(),
  timezone: text("timezone").default("Europe/Tallinn").notNull(),
  createdAt: utcTimestamp("created_at").defaultNow().notNull(),
  updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
});

export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull(),
    invitedByUserId: uuid("invited_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    expiresAt: utcTimestamp("expires_at").notNull(),
    revokedAt: utcTimestamp("revoked_at"),
    consumedAt: utcTimestamp("consumed_at"),
    consumedByUserId: uuid("consumed_by_user_id").references(() => users.id, {
      onDelete: "restrict"
    }),
    redemptionId: uuid("redemption_id"),
    redemptionReservedUntil: utcTimestamp("redemption_reserved_until"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    unique("invitations_token_hash_unique").on(table.tokenHash),
    index("invitations_email_idx").on(table.email),
    check("invitations_email_normalized", sql`${table.email} = lower(btrim(${table.email}))`),
    check(
      "invitations_consumption_pair",
      sql`(${table.consumedAt} is null) = (${table.consumedByUserId} is null)`
    ),
    check(
      "invitations_reservation_pair",
      sql`(${table.redemptionId} is null) = (${table.redemptionReservedUntil} is null)`
    )
  ]
);

export const vehicles = pgTable(
  "vehicles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    registrationNumber: text("registration_number"),
    vin: text("vin"),
    model: text("model").notNull(),
    chassis: text("chassis"),
    modelYear: integer("model_year"),
    engine: text("engine"),
    fuelType: fuelType("fuel_type"),
    preferredFuelGrade: text("preferred_fuel_grade"),
    fuelTankLiters: numeric("fuel_tank_liters", { precision: 6, scale: 2 }),
    acquiredOn: date("acquired_on", { mode: "string" }),
    acquisitionKm: integer("acquisition_km"),
    acquisitionPriceEurCents: integer("acquisition_price_eur_cents"),
    archivedAt: utcTimestamp("archived_at"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    unique("vehicles_owner_id_id_unique").on(table.ownerId, table.id),
    uniqueIndex("vehicles_owner_vin_unique")
      .on(table.ownerId, table.vin)
      .where(sql`${table.vin} is not null`),
    index("vehicles_owner_archived_idx").on(table.ownerId, table.archivedAt),
    check("vehicles_model_not_blank", sql`length(btrim(${table.model})) between 1 and 120`),
    check(
      "vehicles_model_year_valid",
      sql`${table.modelYear} is null or ${table.modelYear} between 1886 and 2200`
    ),
    check(
      "vehicles_tank_positive",
      sql`${table.fuelTankLiters} is null or ${table.fuelTankLiters} > 0`
    ),
    check(
      "vehicles_acquisition_km_nonnegative",
      sql`${table.acquisitionKm} is null or ${table.acquisitionKm} >= 0`
    ),
    check(
      "vehicles_acquisition_price_nonnegative",
      sql`${table.acquisitionPriceEurCents} is null or ${table.acquisitionPriceEurCents} >= 0`
    )
  ]
);

export const selectedVehiclePreferences = pgTable(
  "selected_vehicle_preferences",
  {
    ownerId: uuid("owner_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    vehicleId: uuid("vehicle_id").notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "selected_vehicle_owner_vehicle_fk"
    }).onDelete("cascade")
  ]
);

export const odometerReadings = pgTable(
  "odometer_readings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    km: integer("km").notNull(),
    measuredAt: utcTimestamp("measured_at").notNull(),
    provenance: odometerProvenance("provenance").notNull(),
    precision: text("precision").default("exact").notNull(),
    reviewStatus: odometerReviewStatus("review_status").default("accepted").notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "odometer_owner_vehicle_fk"
    }).onDelete("restrict"),
    index("odometer_owner_vehicle_measured_idx").on(
      table.ownerId,
      table.vehicleId,
      table.measuredAt
    ),
    uniqueIndex("odometer_manual_submission_unique").on(
      table.ownerId,
      table.vehicleId,
      table.provenance,
      table.measuredAt,
      table.km
    ),
    check("odometer_km_nonnegative", sql`${table.km} >= 0`)
  ]
);

export const auditRecords = pgTable(
  "audit_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    vehicleId: uuid("vehicle_id"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    safeSummary: text("safe_summary"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    index("audit_owner_created_idx").on(table.ownerId, table.createdAt),
    check("audit_action_not_blank", sql`length(btrim(${table.action})) > 0`)
  ]
);

export const developmentEmails = pgTable(
  "development_emails",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    recipient: text("recipient").notNull(),
    purpose: text("purpose").notNull(),
    subject: text("subject").notNull(),
    actionUrl: text("action_url").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    index("development_emails_recipient_created_idx").on(table.recipient, table.createdAt)
  ]
);

export const endpointRateLimits = pgTable(
  "endpoint_rate_limits",
  {
    keyHash: text("key_hash").notNull(),
    bucket: text("bucket").notNull(),
    windowStartedAt: utcTimestamp("window_started_at").notNull(),
    attempts: integer("attempts").default(1).notNull(),
    expiresAt: utcTimestamp("expires_at").notNull()
  },
  (table) => [
    primaryKey({ columns: [table.keyHash, table.bucket, table.windowStartedAt] }),
    index("endpoint_rate_limits_expiry_idx").on(table.expiresAt),
    check("endpoint_rate_limits_attempts_positive", sql`${table.attempts} > 0`)
  ]
);

export const bmwConnections = pgTable(
  "bmw_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    providerMode: bmwProviderMode("provider_mode").notNull(),
    status: bmwConnectionStatus("status").default("disabled").notNull(),
    liveEnabled: boolean("live_enabled").default(false).notNull(),
    encryptedClientId: text("encrypted_client_id"),
    encryptedStreamingUsername: text("encrypted_streaming_username"),
    externalAccountHash: text("external_account_hash"),
    encryptedAccessToken: text("encrypted_access_token"),
    encryptedIdToken: text("encrypted_id_token"),
    encryptedRefreshToken: text("encrypted_refresh_token"),
    accessTokenExpiresAt: utcTimestamp("access_token_expires_at"),
    idTokenExpiresAt: utcTimestamp("id_token_expires_at"),
    refreshTokenExpiresAt: utcTimestamp("refresh_token_expires_at"),
    tokenVersion: integer("token_version").default(0).notNull(),
    stateVersion: integer("state_version").default(0).notNull(),
    personalOwnerHash: text("personal_owner_hash"),
    streamStatus: bmwStreamStatus("stream_status").default("stopped").notNull(),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: utcTimestamp("lease_expires_at"),
    leaseGeneration: integer("lease_generation").default(0).notNull(),
    refreshClaimToken: uuid("refresh_claim_token"),
    refreshClaimExpiresAt: utcTimestamp("refresh_claim_expires_at"),
    containerClaimToken: uuid("container_claim_token"),
    containerClaimExpiresAt: utcTimestamp("container_claim_expires_at"),
    lastSuccessfulSyncAt: utcTimestamp("last_successful_sync_at"),
    lastMeasurementAt: utcTimestamp("last_measurement_at"),
    lastErrorCode: text("last_error_code"),
    consentedAt: utcTimestamp("consented_at"),
    disconnectedAt: utcTimestamp("disconnected_at"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    unique("bmw_connections_owner_id_id_unique").on(table.ownerId, table.id),
    unique("bmw_connections_owner_id_mode_unique").on(table.ownerId, table.id, table.providerMode),
    unique("bmw_connections_owner_mode_unique").on(table.ownerId, table.providerMode),
    uniqueIndex("bmw_connections_external_account_unique")
      .on(table.externalAccountHash)
      .where(sql`${table.externalAccountHash} is not null`),
    index("bmw_connections_lease_idx").on(table.status, table.leaseExpiresAt),
    check("bmw_connections_token_version_nonnegative", sql`${table.tokenVersion} >= 0`),
    check("bmw_connections_state_version_nonnegative", sql`${table.stateVersion} >= 0`),
    check("bmw_connections_lease_generation_nonnegative", sql`${table.leaseGeneration} >= 0`),
    check(
      "bmw_connections_lease_pair",
      sql`(${table.leaseOwner} is null) = (${table.leaseExpiresAt} is null)`
    ),
    check(
      "bmw_connections_refresh_claim_pair",
      sql`(${table.refreshClaimToken} is null) = (${table.refreshClaimExpiresAt} is null)`
    ),
    check(
      "bmw_connections_container_claim_pair",
      sql`(${table.containerClaimToken} is null) = (${table.containerClaimExpiresAt} is null)`
    ),
    check(
      "bmw_connections_live_personal_only",
      sql`not ${table.liveEnabled} or ${table.providerMode} = 'personal'`
    )
  ]
);

export const bmwAuthorizationAttempts = pgTable(
  "bmw_authorization_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    intendedVehicleId: uuid("intended_vehicle_id").notNull(),
    status: bmwAuthorizationStatus("status").default("pending").notNull(),
    encryptedDeviceCode: text("encrypted_device_code"),
    encryptedCodeVerifier: text("encrypted_code_verifier"),
    encryptedUserCode: text("encrypted_user_code"),
    verificationUri: text("verification_uri").notNull(),
    pollIntervalSeconds: integer("poll_interval_seconds").notNull(),
    expiresAt: utcTimestamp("expires_at").notNull(),
    lastPolledAt: utcTimestamp("last_polled_at"),
    nextPollAt: utcTimestamp("next_poll_at").notNull(),
    pollClaimToken: uuid("poll_claim_token"),
    pollClaimExpiresAt: utcTimestamp("poll_claim_expires_at"),
    linkClaimToken: uuid("link_claim_token"),
    linkClaimExpiresAt: utcTimestamp("link_claim_expires_at"),
    linkClaimVin: text("link_claim_vin"),
    expectedConnectionStateVersion: integer("expected_connection_state_version").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.connectionId],
      foreignColumns: [bmwConnections.ownerId, bmwConnections.id],
      name: "bmw_authorization_owner_connection_fk"
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.ownerId, table.intendedVehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "bmw_authorization_owner_vehicle_fk"
    }).onDelete("restrict"),
    index("bmw_authorization_owner_status_idx").on(table.ownerId, table.status, table.expiresAt),
    check("bmw_authorization_poll_interval_positive", sql`${table.pollIntervalSeconds} > 0`),
    check(
      "bmw_authorization_link_claim_complete",
      sql`(${table.linkClaimToken} is null and ${table.linkClaimExpiresAt} is null and ${table.linkClaimVin} is null) or (${table.linkClaimToken} is not null and ${table.linkClaimExpiresAt} is not null and ${table.linkClaimVin} is not null)`
    ),
    check(
      "bmw_authorization_expected_state_nonnegative",
      sql`${table.expectedConnectionStateVersion} >= 0`
    )
  ]
);

export const bmwVehicleLinks = pgTable(
  "bmw_vehicle_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    providerMode: bmwProviderMode("provider_mode").notNull(),
    connectionId: uuid("connection_id").notNull(),
    externalVin: text("external_vin").notNull(),
    containerId: text("container_id"),
    enabled: boolean("enabled").default(false).notNull(),
    verifiedAt: utcTimestamp("verified_at").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "bmw_vehicle_links_owner_vehicle_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.connectionId, table.providerMode],
      foreignColumns: [bmwConnections.ownerId, bmwConnections.id, bmwConnections.providerMode],
      name: "bmw_vehicle_links_owner_connection_mode_fk"
    }).onDelete("cascade"),
    unique("bmw_vehicle_links_owner_vehicle_unique").on(table.ownerId, table.vehicleId),
    unique("bmw_vehicle_links_connection_vin_unique").on(table.connectionId, table.externalVin),
    index("bmw_vehicle_links_owner_connection_idx").on(table.ownerId, table.connectionId),
    check("bmw_vehicle_links_vin_valid", sql`${table.externalVin} ~ '^[A-HJ-NPR-Z0-9]{17}$'`)
  ]
);

export const telemetryRaw = pgTable(
  "telemetry_raw",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    providerMode: bmwProviderMode("provider_mode").notNull(),
    source: telemetrySource("source").notNull(),
    sanitizedPayload: jsonb("sanitized_payload").notNull(),
    byteCount: integer("byte_count").notNull(),
    fingerprint: text("fingerprint").notNull(),
    providerEnvelopeAt: utcTimestamp("provider_envelope_at"),
    receivedAt: utcTimestamp("received_at").notNull(),
    expiresAt: utcTimestamp("expires_at").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "telemetry_raw_owner_vehicle_fk"
    }).onDelete("restrict"),
    unique("telemetry_raw_owner_fingerprint_unique").on(
      table.ownerId,
      table.vehicleId,
      table.source,
      table.fingerprint
    ),
    index("telemetry_raw_expiry_idx").on(table.expiresAt),
    check("telemetry_raw_size_bounded", sql`${table.byteCount} between 2 and 262144`)
  ]
);

export const telemetrySamples = pgTable(
  "telemetry_samples",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    providerMode: bmwProviderMode("provider_mode").notNull(),
    connectionId: uuid("connection_id"),
    descriptor: text("descriptor").notNull(),
    measuredAt: utcTimestamp("measured_at"),
    providerEnvelopeAt: utcTimestamp("provider_envelope_at"),
    receivedAt: utcTimestamp("received_at").notNull(),
    normalizedValue: numeric("normalized_value", { precision: 20, scale: 6 }),
    normalizedStatusCode: text("normalized_status_code"),
    structuredValue: jsonb("structured_value"),
    canonicalUnit: text("canonical_unit"),
    originalValue: text("original_value"),
    originalUnit: text("original_unit"),
    source: telemetrySource("source").notNull(),
    availability: telemetryAvailabilityState("availability").notNull(),
    dedupKey: text("dedup_key").notNull(),
    reviewReason: text("review_reason"),
    leaseGeneration: integer("lease_generation"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "telemetry_samples_owner_vehicle_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.connectionId, table.providerMode],
      foreignColumns: [bmwConnections.ownerId, bmwConnections.id, bmwConnections.providerMode],
      name: "telemetry_samples_owner_connection_mode_fk"
    }).onDelete("restrict"),
    unique("telemetry_samples_owner_dedup_unique").on(
      table.ownerId,
      table.vehicleId,
      table.providerMode,
      table.dedupKey
    ),
    unique("telemetry_samples_identity_unique").on(
      table.ownerId,
      table.vehicleId,
      table.providerMode,
      table.descriptor,
      table.id
    ),
    index("telemetry_samples_vehicle_descriptor_time_idx").on(
      table.ownerId,
      table.vehicleId,
      table.descriptor,
      table.measuredAt
    ),
    check("telemetry_samples_descriptor_not_blank", sql`length(btrim(${table.descriptor})) > 0`),
    check(
      "telemetry_samples_value_state",
      sql`(${table.availability} in ('available', 'conflict') and ${table.measuredAt} is not null and ((${table.normalizedValue} is not null)::int + (${table.normalizedStatusCode} is not null)::int + (${table.structuredValue} is not null)::int) = 1) or (${table.availability} in ('unavailable', 'quarantined') and ${table.normalizedValue} is null and ${table.normalizedStatusCode} is null and ${table.structuredValue} is null)`
    ),
    check(
      "telemetry_samples_status_bounded",
      sql`${table.normalizedStatusCode} is null or length(${table.normalizedStatusCode}) between 1 and 64`
    ),
    check(
      "telemetry_samples_structured_descriptor",
      sql`${table.structuredValue} is null or ${table.descriptor} = 'vehicle.status.conditionBasedServices'`
    )
  ]
);

export const telemetryLatest = pgTable(
  "telemetry_latest",
  {
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    providerMode: bmwProviderMode("provider_mode").notNull(),
    descriptor: text("descriptor").notNull(),
    sampleId: uuid("sample_id").notNull(),
    measuredAt: utcTimestamp("measured_at").notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    primaryKey({ columns: [table.ownerId, table.vehicleId, table.providerMode, table.descriptor] }),
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "telemetry_latest_owner_vehicle_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [
        table.ownerId,
        table.vehicleId,
        table.providerMode,
        table.descriptor,
        table.sampleId
      ],
      foreignColumns: [
        telemetrySamples.ownerId,
        telemetrySamples.vehicleId,
        telemetrySamples.providerMode,
        telemetrySamples.descriptor,
        telemetrySamples.id
      ],
      name: "telemetry_latest_sample_identity_fk"
    }).onDelete("restrict")
  ]
);

export const telemetryAvailability = pgTable(
  "telemetry_availability",
  {
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    providerMode: bmwProviderMode("provider_mode").notNull(),
    descriptor: text("descriptor").notNull(),
    state: telemetryAvailabilityState("state").notNull(),
    observedAt: utcTimestamp("observed_at").notNull(),
    sourceMeasuredAt: utcTimestamp("source_measured_at"),
    lastValidAt: utcTimestamp("last_valid_at"),
    reason: text("reason"),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    primaryKey({ columns: [table.ownerId, table.vehicleId, table.providerMode, table.descriptor] }),
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "telemetry_availability_owner_vehicle_fk"
    }).onDelete("restrict")
  ]
);

export const syncRuns = pgTable(
  "sync_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    vehicleId: uuid("vehicle_id"),
    kind: syncRunKind("kind").notNull(),
    status: syncRunStatus("status").default("requested").notNull(),
    requestedAt: utcTimestamp("requested_at").defaultNow().notNull(),
    startedAt: utcTimestamp("started_at"),
    completedAt: utcTimestamp("completed_at"),
    leaseGeneration: integer("lease_generation"),
    attemptCount: integer("attempt_count").default(0).notNull(),
    nextAttemptAt: utcTimestamp("next_attempt_at"),
    claimOwner: text("claim_owner"),
    claimToken: uuid("claim_token"),
    claimExpiresAt: utcTimestamp("claim_expires_at"),
    errorCode: text("error_code"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.connectionId],
      foreignColumns: [bmwConnections.ownerId, bmwConnections.id],
      name: "sync_runs_owner_connection_fk"
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "sync_runs_owner_vehicle_fk"
    }).onDelete("restrict"),
    index("sync_runs_claim_idx").on(table.status, table.nextAttemptAt, table.requestedAt),
    index("sync_runs_retention_idx").on(table.completedAt),
    check("sync_runs_attempt_nonnegative", sql`${table.attemptCount} >= 0`)
  ]
);

export const bmwRestBudgets = pgTable(
  "bmw_rest_budgets",
  {
    ownerId: uuid("owner_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    windowStartedAt: utcTimestamp("window_started_at").notNull(),
    used: integer("used").default(0).notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    primaryKey({ columns: [table.ownerId, table.connectionId, table.windowStartedAt] }),
    foreignKey({
      columns: [table.ownerId, table.connectionId],
      foreignColumns: [bmwConnections.ownerId, bmwConnections.id],
      name: "bmw_rest_budgets_owner_connection_fk"
    }).onDelete("cascade"),
    check("bmw_rest_budgets_used_valid", sql`${table.used} between 0 and 50`)
  ]
);

export const authSchema = {
  user: users,
  session: sessions,
  account: accounts,
  verification: verifications
};
