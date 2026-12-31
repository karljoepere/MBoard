import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  type PgTableExtraConfigValue,
  bigint,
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
export const odometerReviewStatus = pgEnum("odometer_review_status", [
  "accepted",
  "needs_review",
  /** Marked as wrong by the owner (M12h): kept, and used nowhere. */
  "rejected"
]);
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
    // Milestone 12b (ADR-027): Better Auth's two-factor plugin sets this once the first code from
    // the authenticator app is accepted; while it is true, a password sign-in asks for a code.
    twoFactorEnabled: boolean("two_factor_enabled").default(false).notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    uniqueIndex("users_email_lower_unique").on(sql`lower(${table.email})`),
    check("users_email_normalized", sql`${table.email} = lower(btrim(${table.email}))`)
  ]
);

/**
 * Milestone 12b (ADR-027): Better Auth's two-factor plugin table (model `twoFactor`, plural
 * `twoFactors`). `secret` and `backup_codes` are encrypted by Better Auth with
 * `BETTER_AUTH_SECRET`; MBoard never decrypts them except to count the unused backup codes. One
 * row per user. No `updated_at`: the plugin's updates would never set it.
 */
export const twoFactors = pgTable(
  "two_factors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    verified: boolean("verified").default(false).notNull(),
    failedVerificationCount: integer("failed_verification_count").default(0).notNull(),
    lockedUntil: utcTimestamp("locked_until"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    unique("two_factors_user_id_unique").on(table.userId),
    check(
      "two_factors_failed_verification_count_nonnegative",
      sql`${table.failedVerificationCount} >= 0`
    )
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
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    rejectedAt: utcTimestamp("rejected_at"),
    rejectedByUserId: uuid("rejected_by_user_id").references(() => users.id, {
      onDelete: "restrict"
    })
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
    check("odometer_km_nonnegative", sql`${table.km} >= 0`),
    // Compared as text: a new enum value can't be used in the transaction that adds it (0026).
    check(
      "odometer_rejected_consistent",
      sql`(${table.reviewStatus}::text = 'rejected') = (${table.rejectedAt} is not null) and (${table.rejectedAt} is null) = (${table.rejectedByUserId} is null)`
    )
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
    /** The plain-text body (M12d), so a captured reminder can be read; `null` for older rows. */
    bodyText: text("body_text"),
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
    /** When the last live-stream connection (or attempt) ended: BMW wants 65 seconds between two. */
    lastStreamDisconnectedAt: utcTimestamp("last_stream_disconnected_at"),
    /** When `status` last changed; null for a row that hasn't changed state since M12f. */
    statusChangedAt: utcTimestamp("status_changed_at"),
    /** Since when every token refresh has failed without BMW refusing the token; null: none has. */
    tokenRefreshFailingSince: utcTimestamp("token_refresh_failing_since"),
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

// Milestone 5a — maintenance and history. Every row is owner-scoped; vehicle children use
// (owner_id, vehicle_id, ...) composite keys so a child can never point at another vehicle's row.

/** Built-in, name-only catalogue keys. Labels live in `@mboard/domain`; no default intervals. */
export const MAINTENANCE_CATALOGUE_KEYS = [
  "engine_oil_filter",
  "spark_plugs",
  "brake_fluid",
  "transmission_fluid",
  "differential_oil",
  "air_filter",
  "cabin_filter",
  "engine_coolant",
  "auxiliary_coolant",
  "belts_tensioners",
  "brake_pads",
  "brake_discs",
  "other"
] as const;

export const expenseCategory = pgEnum("expense_category", [
  "fuel",
  "maintenance",
  "repairs",
  "wheels_tires",
  "modifications",
  "insurance",
  "taxes_fees",
  "detailing",
  "track_days",
  "other"
]);
export const actionItemKind = pgEnum("action_item_kind", ["issue", "task"]);
export const actionItemStatus = pgEnum("action_item_status", ["open", "in_progress", "completed"]);
export const actionItemPriority = pgEnum("action_item_priority", ["low", "medium", "high"]);

// Milestone 5c: provenance, precision, ownership and coverage of history records.
export const serviceEventOwnershipScope = pgEnum("service_event_ownership_scope", [
  "owner",
  "previous_owner"
]);
export const recordPrecision = pgEnum("record_precision", ["exact", "approximate"]);
export const serviceEventCoverage = pgEnum("service_event_coverage", [
  "none",
  "warranty",
  "insurance"
]);
export const recordSource = pgEnum("record_source", [
  "app",
  "invoice",
  "bmw_service_report",
  "bank_record",
  "owner_record"
]);

/** `source_reference`: trimmed, 1–120 characters, no control characters. */
function sourceReferenceValid(column: AnyPgColumn) {
  return sql`${column} is null or (length(${column}) between 1 and 120 and ${column} = btrim(${column}) and ${column} !~ '[[:cntrl:]]')`;
}

export const maintenanceCustomTypes = pgTable(
  "maintenance_custom_types",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    unique("maintenance_custom_types_owner_id_id_unique").on(table.ownerId, table.id),
    uniqueIndex("maintenance_custom_types_owner_name_unique").on(
      table.ownerId,
      sql`lower(${table.name})`
    ),
    check(
      "maintenance_custom_types_name_valid",
      sql`length(btrim(${table.name})) between 1 and 80 and ${table.name} = btrim(${table.name})`
    )
  ]
);

export const maintenanceSchedules = pgTable(
  "maintenance_schedules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    catalogueKey: text("catalogue_key"),
    customTypeId: uuid("custom_type_id"),
    intervalKm: integer("interval_km"),
    intervalMonths: integer("interval_months"),
    active: boolean("active").default(true).notNull(),
    notes: text("notes"),
    /** User-entered "last done" baseline; not a service event. */
    baselineOn: date("baseline_on", { mode: "string" }),
    baselineKm: integer("baseline_km"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "maintenance_schedules_owner_vehicle_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.customTypeId],
      foreignColumns: [maintenanceCustomTypes.ownerId, maintenanceCustomTypes.id],
      name: "maintenance_schedules_owner_custom_type_fk"
    }).onDelete("restrict"),
    unique("maintenance_schedules_owner_vehicle_id_unique").on(
      table.ownerId,
      table.vehicleId,
      table.id
    ),
    uniqueIndex("maintenance_schedules_active_catalogue_unique")
      .on(table.ownerId, table.vehicleId, table.catalogueKey)
      .where(sql`${table.active} and ${table.catalogueKey} is not null`),
    uniqueIndex("maintenance_schedules_active_custom_unique")
      .on(table.ownerId, table.vehicleId, table.customTypeId)
      .where(sql`${table.active} and ${table.customTypeId} is not null`),
    check(
      "maintenance_schedules_one_type",
      sql`(${table.catalogueKey} is null) <> (${table.customTypeId} is null)`
    ),
    check(
      "maintenance_schedules_catalogue_key_valid",
      sql`${table.catalogueKey} is null or ${table.catalogueKey} in (${sql.raw(
        MAINTENANCE_CATALOGUE_KEYS.map((key) => `'${key}'`).join(", ")
      )})`
    ),
    check(
      "maintenance_schedules_interval_required",
      sql`${table.intervalKm} is not null or ${table.intervalMonths} is not null`
    ),
    check(
      "maintenance_schedules_interval_km_valid",
      sql`${table.intervalKm} is null or ${table.intervalKm} between 1 and 1000000`
    ),
    check(
      "maintenance_schedules_interval_months_valid",
      sql`${table.intervalMonths} is null or ${table.intervalMonths} between 1 and 600`
    ),
    check(
      "maintenance_schedules_baseline_km_valid",
      sql`${table.baselineKm} is null or ${table.baselineKm} between 0 and 9999999`
    ),
    check(
      "maintenance_schedules_notes_bounded",
      sql`${table.notes} is null or length(${table.notes}) between 1 and 2000`
    )
  ]
);

/** Completed service events only; the odometer value is stored here, never in odometer history. */
export const serviceEvents = pgTable(
  "service_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    occurredOn: date("occurred_on", { mode: "string" }).notNull(),
    odometerKm: integer("odometer_km"),
    performer: text("performer"),
    notes: text("notes"),
    idempotencyKey: uuid("idempotency_key").notNull(),
    // M5c: previous-owner work is history only; it never carries expenses (see expenses FK).
    ownershipScope: serviceEventOwnershipScope("ownership_scope").default("owner").notNull(),
    /** Latest possible date when the exact day is unknown; null = `occurred_on` is exact. */
    occurredOnLatest: date("occurred_on_latest", { mode: "string" }),
    /** Required exactly when `odometer_km` is set. */
    odometerPrecision: recordPrecision("odometer_precision"),
    coverage: serviceEventCoverage("coverage").default("none").notNull(),
    source: recordSource("source").default("app").notNull(),
    sourceReference: text("source_reference"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "service_events_owner_vehicle_fk"
    }).onDelete("restrict"),
    unique("service_events_owner_vehicle_id_unique").on(table.ownerId, table.vehicleId, table.id),
    // M5c: target of the expenses scope FK that keeps expenses off previous-owner events.
    unique("service_events_owner_vehicle_id_scope_unique").on(
      table.ownerId,
      table.vehicleId,
      table.id,
      table.ownershipScope
    ),
    check(
      "service_events_date_range_valid",
      sql`${table.occurredOnLatest} is null or ${table.occurredOnLatest} >= ${table.occurredOn}`
    ),
    check(
      "service_events_odometer_precision_consistent",
      sql`(${table.odometerKm} is null) = (${table.odometerPrecision} is null)`
    ),
    check("service_events_source_reference_valid", sourceReferenceValid(table.sourceReference)),
    unique("service_events_owner_idempotency_unique").on(table.ownerId, table.idempotencyKey),
    index("service_events_owner_vehicle_date_idx").on(
      table.ownerId,
      table.vehicleId,
      table.occurredOn
    ),
    check(
      "service_events_odometer_valid",
      sql`${table.odometerKm} is null or ${table.odometerKm} between 0 and 9999999`
    ),
    check(
      "service_events_performer_bounded",
      sql`${table.performer} is null or length(btrim(${table.performer})) between 1 and 120`
    ),
    check(
      "service_events_notes_bounded",
      sql`${table.notes} is null or length(${table.notes}) between 1 and 2000`
    ),
    check("service_events_date_plausible", sql`${table.occurredOn} >= date '1900-01-01'`)
  ]
);

export const serviceEventWorkItems = pgTable(
  "service_event_work_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    eventId: uuid("event_id").notNull(),
    position: integer("position").notNull(),
    description: text("description").notNull(),
    scheduleId: uuid("schedule_id"),
    performed: boolean("performed").default(true).notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.eventId],
      foreignColumns: [serviceEvents.ownerId, serviceEvents.vehicleId, serviceEvents.id],
      name: "service_event_work_items_owner_event_fk"
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.scheduleId],
      foreignColumns: [
        maintenanceSchedules.ownerId,
        maintenanceSchedules.vehicleId,
        maintenanceSchedules.id
      ],
      name: "service_event_work_items_owner_schedule_fk"
    }).onDelete("restrict"),
    unique("service_event_work_items_event_position_unique").on(
      table.ownerId,
      table.eventId,
      table.position
    ),
    index("service_event_work_items_schedule_idx").on(
      table.ownerId,
      table.vehicleId,
      table.scheduleId
    ),
    check(
      "service_event_work_items_description_valid",
      sql`length(btrim(${table.description})) between 1 and 300`
    ),
    check("service_event_work_items_position_valid", sql`${table.position} between 0 and 49`)
  ]
);

// ---------------------------------------------------------------------------------------------
// Milestone 6: wheels and tires (defined before `expenses`, which may reference a tire set).
// Wheels and tires are separate records; distance follows the tire set (ADR-018).

export const tireType = pgEnum("tire_type", [
  "summer",
  "winter_friction",
  "winter_studded",
  "all_season",
  "track",
  "other"
]);
export const tireDistanceKind = pgEnum("tire_distance_kind", [
  "new",
  "exact",
  "approximate",
  "unknown"
]);
export const tireDatePrecision = pgEnum("tire_date_precision", ["exact", "month"]);

/** Optional trimmed name part (brand/model), 1–60 characters. */
function tireNameValid(column: AnyPgColumn) {
  return sql`${column} is null or (length(${column}) between 1 and 60 and ${column} = btrim(${column}) and ${column} !~ '[[:cntrl:]]')`;
}

/** Rim diameter (in): 10–30 in 0.5 steps; width (in): 3–15 in 0.5 steps; offset ET −100…150 mm. */
function wheelAxleChecks(
  prefix: "front" | "rear",
  diameter: AnyPgColumn,
  width: AnyPgColumn,
  offset: AnyPgColumn
) {
  return [
    check(
      `wheel_sets_${prefix}_diameter_valid`,
      sql`${diameter} is null or (${diameter} between 10 and 30 and ${diameter} * 2 = floor(${diameter} * 2))`
    ),
    check(
      `wheel_sets_${prefix}_width_valid`,
      sql`${width} is null or (${width} between 3 and 15 and ${width} * 2 = floor(${width} * 2))`
    ),
    check(
      `wheel_sets_${prefix}_offset_valid`,
      sql`${offset} is null or ${offset} between -100 and 150`
    )
  ];
}

export const wheelSets = pgTable(
  "wheel_sets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    brand: text("brand"),
    model: text("model"),
    frontDiameterIn: numeric("front_diameter_in", { precision: 3, scale: 1 }),
    frontWidthIn: numeric("front_width_in", { precision: 3, scale: 1 }),
    frontOffsetMm: integer("front_offset_mm"),
    rearDiameterIn: numeric("rear_diameter_in", { precision: 3, scale: 1 }),
    rearWidthIn: numeric("rear_width_in", { precision: 3, scale: 1 }),
    rearOffsetMm: integer("rear_offset_mm"),
    /** Spacer thickness per side; 0 means none. */
    frontSpacerMm: integer("front_spacer_mm").default(0).notNull(),
    rearSpacerMm: integer("rear_spacer_mm").default(0).notNull(),
    notes: text("notes"),
    idempotencyKey: uuid("idempotency_key").notNull(),
    archivedAt: utcTimestamp("archived_at"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "wheel_sets_owner_vehicle_fk"
    }).onDelete("restrict"),
    unique("wheel_sets_owner_vehicle_id_unique").on(table.ownerId, table.vehicleId, table.id),
    unique("wheel_sets_owner_idempotency_unique").on(table.ownerId, table.idempotencyKey),
    check(
      "wheel_sets_name_required",
      sql`${table.brand} is not null or ${table.model} is not null`
    ),
    check("wheel_sets_brand_valid", tireNameValid(table.brand)),
    check("wheel_sets_model_valid", tireNameValid(table.model)),
    ...wheelAxleChecks("front", table.frontDiameterIn, table.frontWidthIn, table.frontOffsetMm),
    ...wheelAxleChecks("rear", table.rearDiameterIn, table.rearWidthIn, table.rearOffsetMm),
    check(
      "wheel_sets_spacers_valid",
      sql`${table.frontSpacerMm} between 0 and 50 and ${table.rearSpacerMm} between 0 and 50`
    ),
    check(
      "wheel_sets_notes_bounded",
      sql`${table.notes} is null or length(${table.notes}) between 1 and 2000`
    )
  ]
);

/** Tire width 125–405 mm (steps of 5), aspect 20–95, rim 10–30 in (0.5 steps), short marking. */
function tireSizeChecks(
  prefix: "front" | "rear",
  width: AnyPgColumn,
  aspect: AnyPgColumn,
  rim: AnyPgColumn,
  marking: AnyPgColumn
) {
  return [
    check(
      `tire_sets_${prefix}_width_valid`,
      sql`${width} between 125 and 405 and ${width} % 5 = 0`
    ),
    check(`tire_sets_${prefix}_aspect_valid`, sql`${aspect} between 20 and 95`),
    check(
      `tire_sets_${prefix}_rim_valid`,
      sql`${rim} between 10 and 30 and ${rim} * 2 = floor(${rim} * 2)`
    ),
    check(
      `tire_sets_${prefix}_marking_valid`,
      sql`${marking} is null or (${marking} = btrim(${marking}) and ${marking} ~ '^[0-9A-Za-z/() ]{1,16}$')`
    )
  ];
}

export const tireSets = pgTable(
  "tire_sets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    brand: text("brand").notNull(),
    model: text("model").notNull(),
    type: tireType("type").notNull(),
    frontWidthMm: integer("front_width_mm").notNull(),
    frontAspectRatio: integer("front_aspect_ratio").notNull(),
    frontRimIn: numeric("front_rim_in", { precision: 3, scale: 1 }).notNull(),
    frontMarking: text("front_marking"),
    rearWidthMm: integer("rear_width_mm").notNull(),
    rearAspectRatio: integer("rear_aspect_ratio").notNull(),
    rearRimIn: numeric("rear_rim_in", { precision: 3, scale: 1 }).notNull(),
    rearMarking: text("rear_marking"),
    /** Current wheels; null = not mounted on wheels. Past periods keep their own snapshot. */
    wheelSetId: uuid("wheel_set_id"),
    distanceBeforeKind: tireDistanceKind("distance_before_kind").notNull(),
    distanceBeforeKm: integer("distance_before_km"),
    notes: text("notes"),
    idempotencyKey: uuid("idempotency_key").notNull(),
    archivedAt: utcTimestamp("archived_at"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "tire_sets_owner_vehicle_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.wheelSetId],
      foreignColumns: [wheelSets.ownerId, wheelSets.vehicleId, wheelSets.id],
      name: "tire_sets_owner_wheel_set_fk"
    }).onDelete("restrict"),
    unique("tire_sets_owner_vehicle_id_unique").on(table.ownerId, table.vehicleId, table.id),
    unique("tire_sets_owner_idempotency_unique").on(table.ownerId, table.idempotencyKey),
    // A wheel set is the current wheels of at most one non-archived tire set.
    uniqueIndex("tire_sets_current_wheels_unique")
      .on(table.ownerId, table.vehicleId, table.wheelSetId)
      .where(sql`${table.archivedAt} is null and ${table.wheelSetId} is not null`),
    check(
      "tire_sets_brand_valid",
      sql`length(${table.brand}) between 1 and 60 and ${table.brand} = btrim(${table.brand}) and ${table.brand} !~ '[[:cntrl:]]'`
    ),
    check(
      "tire_sets_model_valid",
      sql`length(${table.model}) between 1 and 60 and ${table.model} = btrim(${table.model}) and ${table.model} !~ '[[:cntrl:]]'`
    ),
    ...tireSizeChecks(
      "front",
      table.frontWidthMm,
      table.frontAspectRatio,
      table.frontRimIn,
      table.frontMarking
    ),
    ...tireSizeChecks(
      "rear",
      table.rearWidthMm,
      table.rearAspectRatio,
      table.rearRimIn,
      table.rearMarking
    ),
    check(
      "tire_sets_distance_before_consistent",
      sql`(${table.distanceBeforeKind} = 'new' and ${table.distanceBeforeKm} = 0) or (${table.distanceBeforeKind} in ('exact', 'approximate') and ${table.distanceBeforeKm} between 0 and 9999999) or (${table.distanceBeforeKind} = 'unknown' and ${table.distanceBeforeKm} is null)`
    ),
    check(
      "tire_sets_notes_bounded",
      sql`${table.notes} is null or length(${table.notes}) between 1 and 2000`
    )
  ]
);

// ---------------------------------------------------------------------------------------------
// Milestone 9: modifications (defined before `expenses`, which may reference a modification).
// One record per purchase; fixed categories plus custom label/value fields (ADR-021).

export const modificationCategory = pgEnum("modification_category", [
  "exhaust",
  "suspension",
  "brakes",
  "intake_engine",
  "wheels_hubs",
  "exterior",
  "interior",
  "electronics_coding",
  "other"
]);
export const modificationStatus = pgEnum("modification_status", ["installed", "removed"]);

/** Optional trimmed text without control characters, 1–`maximum` characters. */
function optionalBoundedText(column: AnyPgColumn, maximum: number) {
  return sql`${column} is null or (length(${column}) between 1 and ${sql.raw(String(maximum))} and ${column} = btrim(${column}) and ${column} !~ '[[:cntrl:]]')`;
}

/** A date with its precision (month = the 1st), and a km with its precision, each optional. */
function modificationPointChecks(
  prefix: "installed" | "removed",
  on: AnyPgColumn,
  precision: AnyPgColumn,
  km: AnyPgColumn,
  kmPrecision: AnyPgColumn
) {
  return [
    check(
      `modifications_${prefix}_date_valid`,
      sql`(${on} is null) = (${precision} is null) and (${on} is null or (${on} >= date '1900-01-01' and (${precision} = 'exact' or extract(day from ${on}) = 1)))`
    ),
    check(
      `modifications_${prefix}_km_valid`,
      sql`(${km} is null) = (${kmPrecision} is null) and (${km} is null or ${km} between 0 and 9999999)`
    )
  ];
}

export const modifications = pgTable(
  "modifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    name: text("name").notNull(),
    category: modificationCategory("category").notNull(),
    brand: text("brand"),
    partNumber: text("part_number"),
    /** http(s) only (CHECK on the scheme; the API validates the whole link). */
    url: text("url"),
    notes: text("notes"),
    status: modificationStatus("status").default("installed").notNull(),
    /** The part was on the car when the owner bought it ("Came with the car"). */
    fittedBeforeOwnership: boolean("fitted_before_ownership").default(false).notNull(),
    /** A month-precision date is stored as the month's first day (as in M6). */
    installedOn: date("installed_on", { mode: "string" }),
    installedOnPrecision: tireDatePrecision("installed_on_precision"),
    installedKm: integer("installed_km"),
    installedKmPrecision: recordPrecision("installed_km_precision"),
    /** Removal fields are allowed only when the status is `removed`. */
    removedOn: date("removed_on", { mode: "string" }),
    removedOnPrecision: tireDatePrecision("removed_on_precision"),
    removedKm: integer("removed_km"),
    removedKmPrecision: recordPrecision("removed_km_precision"),
    /** Null = unknown. */
    originalPartKept: boolean("original_part_kept"),
    /** `[{ label, value }]`, at most 10 (validated in the API and the domain). */
    customFields: jsonb("custom_fields")
      .$type<Array<{ label: string; value: string }>>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    idempotencyKey: uuid("idempotency_key").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "modifications_owner_vehicle_fk"
    }).onDelete("restrict"),
    unique("modifications_owner_vehicle_id_unique").on(table.ownerId, table.vehicleId, table.id),
    unique("modifications_owner_idempotency_unique").on(table.ownerId, table.idempotencyKey),
    check(
      "modifications_name_valid",
      sql`length(${table.name}) between 1 and 120 and ${table.name} = btrim(${table.name}) and ${table.name} !~ '[[:cntrl:]]'`
    ),
    check("modifications_brand_valid", optionalBoundedText(table.brand, 80)),
    check("modifications_part_number_valid", optionalBoundedText(table.partNumber, 80)),
    check(
      "modifications_url_valid",
      sql`${table.url} is null or (length(${table.url}) between 1 and 500 and ${table.url} ~* '^https?://[^[:space:]]+$')`
    ),
    check(
      "modifications_notes_bounded",
      sql`${table.notes} is null or length(${table.notes}) between 1 and 2000`
    ),
    ...modificationPointChecks(
      "installed",
      table.installedOn,
      table.installedOnPrecision,
      table.installedKm,
      table.installedKmPrecision
    ),
    ...modificationPointChecks(
      "removed",
      table.removedOn,
      table.removedOnPrecision,
      table.removedKm,
      table.removedKmPrecision
    ),
    check(
      "modifications_removed_fields_only_when_removed",
      sql`${table.status} = 'removed' or (${table.removedOn} is null and ${table.removedOnPrecision} is null and ${table.removedKm} is null and ${table.removedKmPrecision} is null)`
    ),
    // A removal's latest possible day is not before the installation's earliest possible day.
    check(
      "modifications_date_order",
      sql`${table.installedOn} is null or ${table.removedOn} is null or (case when ${table.removedOnPrecision} = 'month' then (${table.removedOn} + interval '1 month' - interval '1 day')::date else ${table.removedOn} end) >= ${table.installedOn}`
    ),
    check(
      "modifications_km_order",
      sql`${table.installedKm} is null or ${table.removedKm} is null or ${table.removedKm} >= ${table.installedKm}`
    ),
    check(
      "modifications_custom_fields_valid",
      sql`jsonb_typeof(${table.customFields}) = 'array' and jsonb_array_length(${table.customFields}) <= 10`
    )
  ]
);

/** One row per payment. `amount_cents` null means unknown, never zero. Estimates are not stored. */
export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    occurredOn: date("occurred_on", { mode: "string" }).notNull(),
    category: expenseCategory("category").notNull(),
    amountCents: integer("amount_cents"),
    description: text("description"),
    eventId: uuid("event_id"),
    idempotencyKey: uuid("idempotency_key").notNull(),
    occurredOnLatest: date("occurred_on_latest", { mode: "string" }),
    amountPrecision: recordPrecision("amount_precision").default("exact").notNull(),
    source: recordSource("source").default("app").notNull(),
    sourceReference: text("source_reference"),
    /**
     * Always 'owner' (CHECK). Together with `expenses_owner_event_scope_fk` it means an expense can
     * only reference an owner-period event, and an event with expenses cannot become a
     * previous-owner event (the FK refuses changing the referenced key). Never written by code.
     */
    eventOwnershipScope: serviceEventOwnershipScope("event_ownership_scope")
      .default("owner")
      .notNull(),
    /** M6: the tire set this payment belongs to (same owner and vehicle only). */
    tireSetId: uuid("tire_set_id"),
    /** M9: the modification this payment belongs to (same owner and vehicle only). */
    modificationId: uuid("modification_id"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    // M9: RESTRICT — a modification with linked expenses is marked as removed, never deleted.
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.modificationId],
      foreignColumns: [modifications.ownerId, modifications.vehicleId, modifications.id],
      name: "expenses_owner_modification_fk"
    }).onDelete("restrict"),
    index("expenses_owner_modification_idx").on(
      table.ownerId,
      table.vehicleId,
      table.modificationId
    ),
    // M9: an expense belongs to a tire set or a modification, not both.
    check(
      "expenses_single_link",
      sql`${table.tireSetId} is null or ${table.modificationId} is null`
    ),
    // M9: fuel is recorded through refuels and never belongs to a modification.
    check(
      "expenses_modification_not_fuel",
      sql`${table.modificationId} is null or ${table.category} <> 'fuel'`
    ),
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "expenses_owner_vehicle_fk"
    }).onDelete("restrict"),
    // M6: RESTRICT — a tire set with linked expenses is archived, never deleted.
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.tireSetId],
      foreignColumns: [tireSets.ownerId, tireSets.vehicleId, tireSets.id],
      name: "expenses_owner_tire_set_fk"
    }).onDelete("restrict"),
    index("expenses_owner_tire_set_idx").on(table.ownerId, table.vehicleId, table.tireSetId),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.eventId, table.eventOwnershipScope],
      foreignColumns: [
        serviceEvents.ownerId,
        serviceEvents.vehicleId,
        serviceEvents.id,
        serviceEvents.ownershipScope
      ],
      name: "expenses_owner_event_scope_fk"
    }),
    check("expenses_event_scope_owner", sql`${table.eventOwnershipScope} = 'owner'`),
    check(
      "expenses_date_range_valid",
      sql`${table.occurredOnLatest} is null or ${table.occurredOnLatest} >= ${table.occurredOn}`
    ),
    check(
      "expenses_approximate_amount_known",
      sql`${table.amountPrecision} = 'exact' or ${table.amountCents} is not null`
    ),
    check("expenses_source_reference_valid", sourceReferenceValid(table.sourceReference)),
    // Deliberately RESTRICT: deleting an event must delete its expenses explicitly after
    // confirmation; money rows are never removed by an implicit cascade.
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.eventId],
      foreignColumns: [serviceEvents.ownerId, serviceEvents.vehicleId, serviceEvents.id],
      name: "expenses_owner_event_fk"
    }).onDelete("restrict"),
    unique("expenses_owner_idempotency_unique").on(table.ownerId, table.idempotencyKey),
    // M5b: target of the owner+vehicle composite FK from expense_attachments.
    unique("expenses_owner_vehicle_id_unique").on(table.ownerId, table.vehicleId, table.id),
    // M7: target of `refuels_owner_expense_fk`, which keeps a refuel's expense a fuel expense.
    unique("expenses_owner_vehicle_id_category_unique").on(
      table.ownerId,
      table.vehicleId,
      table.id,
      table.category
    ),
    index("expenses_owner_vehicle_date_idx").on(table.ownerId, table.vehicleId, table.occurredOn),
    index("expenses_owner_event_idx").on(table.ownerId, table.vehicleId, table.eventId),
    check(
      "expenses_amount_valid",
      sql`${table.amountCents} is null or ${table.amountCents} between 0 and 1000000000`
    ),
    check(
      "expenses_description_bounded",
      sql`${table.description} is null or length(btrim(${table.description})) between 1 and 200`
    ),
    check("expenses_date_plausible", sql`${table.occurredOn} >= date '1900-01-01'`)
  ]
);

export const actionItems = pgTable(
  "action_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    kind: actionItemKind("kind").notNull(),
    title: text("title").notNull(),
    status: actionItemStatus("status").default("open").notNull(),
    priority: actionItemPriority("priority").default("medium").notNull(),
    deadlineOn: date("deadline_on", { mode: "string" }),
    /** An estimate for planning only; never an expense and never counted in costs. */
    estimatedCostCents: integer("estimated_cost_cents"),
    notes: text("notes"),
    resolvedByEventId: uuid("resolved_by_event_id"),
    idempotencyKey: uuid("idempotency_key").notNull(),
    completedAt: utcTimestamp("completed_at"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "action_items_owner_vehicle_fk"
    }).onDelete("restrict"),
    // RESTRICT: event deletion unlinks resolved items explicitly in the same transaction.
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.resolvedByEventId],
      foreignColumns: [serviceEvents.ownerId, serviceEvents.vehicleId, serviceEvents.id],
      name: "action_items_owner_resolving_event_fk"
    }).onDelete("restrict"),
    unique("action_items_owner_idempotency_unique").on(table.ownerId, table.idempotencyKey),
    // M5b: target of the owner+vehicle composite FK from action_item_attachments.
    unique("action_items_owner_vehicle_id_unique").on(table.ownerId, table.vehicleId, table.id),
    index("action_items_owner_vehicle_status_idx").on(table.ownerId, table.vehicleId, table.status),
    check("action_items_title_valid", sql`length(btrim(${table.title})) between 1 and 160`),
    check(
      "action_items_notes_bounded",
      sql`${table.notes} is null or length(${table.notes}) between 1 and 2000`
    ),
    check(
      "action_items_estimate_valid",
      sql`${table.estimatedCostCents} is null or ${table.estimatedCostCents} between 0 and 1000000000`
    ),
    check(
      "action_items_completion_consistent",
      sql`(${table.status} = 'completed') = (${table.completedAt} is not null)`
    ),
    check(
      "action_items_resolution_requires_completion",
      sql`${table.resolvedByEventId} is null or ${table.status} = 'completed'`
    )
  ]
);

// ---------------------------------------------------------------------------------------------
// Milestone 5b: private attachments

export const ATTACHMENT_MAX_STORED_BYTES = 20 * 1024 * 1024;

/**
 * One stored file (a PDF original or a processed WebP image). The file lives in private storage
 * under the random `storage_key`; the display name is sanitized metadata only.
 */
export const attachments = pgTable(
  "attachments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    storageKey: text("storage_key").notNull(),
    displayName: text("display_name").notNull(),
    mediaType: text("media_type").notNull(),
    kind: text("kind").notNull(),
    byteSize: integer("byte_size").notNull(),
    sha256: text("sha256").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "attachments_owner_vehicle_fk"
    }).onDelete("restrict"),
    unique("attachments_storage_key_unique").on(table.storageKey),
    unique("attachments_owner_vehicle_id_unique").on(table.ownerId, table.vehicleId, table.id),
    index("attachments_owner_idx").on(table.ownerId),
    check(
      "attachments_storage_key_uuid",
      sql`${table.storageKey} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`
    ),
    check(
      "attachments_display_name_valid",
      sql`length(${table.displayName}) between 5 and 120 and ${table.displayName} = btrim(${table.displayName}) and ${table.displayName} !~ '[[:cntrl:]/\\\\]'`
    ),
    check(
      "attachments_media_type_allowed",
      sql`${table.mediaType} in ('application/pdf', 'image/webp')`
    ),
    check(
      "attachments_kind_matches_media_type",
      sql`(${table.kind} = 'document' and ${table.mediaType} = 'application/pdf') or (${table.kind} = 'image' and ${table.mediaType} = 'image/webp')`
    ),
    check(
      "attachments_byte_size_valid",
      sql`${table.byteSize} between 1 and ${sql.raw(String(ATTACHMENT_MAX_STORED_BYTES))}`
    ),
    check("attachments_sha256_valid", sql`${table.sha256} ~ '^[0-9a-f]{64}$'`)
  ]
);

export const serviceEventAttachments = pgTable(
  "service_event_attachments",
  {
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    attachmentId: uuid("attachment_id").notNull(),
    serviceEventId: uuid("service_event_id").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    primaryKey({
      name: "service_event_attachments_pk",
      columns: [table.attachmentId, table.serviceEventId]
    }),
    // RESTRICT on both sides: deletes remove links explicitly so orphaned files are never missed.
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.attachmentId],
      foreignColumns: [attachments.ownerId, attachments.vehicleId, attachments.id],
      name: "service_event_attachments_attachment_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.serviceEventId],
      foreignColumns: [serviceEvents.ownerId, serviceEvents.vehicleId, serviceEvents.id],
      name: "service_event_attachments_event_fk"
    }).onDelete("restrict"),
    index("service_event_attachments_target_idx").on(
      table.ownerId,
      table.vehicleId,
      table.serviceEventId
    )
  ]
);

export const expenseAttachments = pgTable(
  "expense_attachments",
  {
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    attachmentId: uuid("attachment_id").notNull(),
    expenseId: uuid("expense_id").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    primaryKey({
      name: "expense_attachments_pk",
      columns: [table.attachmentId, table.expenseId]
    }),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.attachmentId],
      foreignColumns: [attachments.ownerId, attachments.vehicleId, attachments.id],
      name: "expense_attachments_attachment_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.expenseId],
      foreignColumns: [expenses.ownerId, expenses.vehicleId, expenses.id],
      name: "expense_attachments_expense_fk"
    }).onDelete("restrict"),
    index("expense_attachments_target_idx").on(table.ownerId, table.vehicleId, table.expenseId)
  ]
);

export const actionItemAttachments = pgTable(
  "action_item_attachments",
  {
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    attachmentId: uuid("attachment_id").notNull(),
    actionItemId: uuid("action_item_id").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    primaryKey({
      name: "action_item_attachments_pk",
      columns: [table.attachmentId, table.actionItemId]
    }),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.attachmentId],
      foreignColumns: [attachments.ownerId, attachments.vehicleId, attachments.id],
      name: "action_item_attachments_attachment_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.actionItemId],
      foreignColumns: [actionItems.ownerId, actionItems.vehicleId, actionItems.id],
      name: "action_item_attachments_action_item_fk"
    }).onDelete("restrict"),
    index("action_item_attachments_target_idx").on(
      table.ownerId,
      table.vehicleId,
      table.actionItemId
    )
  ]
);

// ---------------------------------------------------------------------------------------------
// Milestone 6: tire usage periods and tire-set photos

/** Latest possible end day ≥ earliest start day (month precision = the whole month). */
const periodLatestEnd = (endOn: AnyPgColumn, endPrecision: AnyPgColumn) =>
  sql`(case when ${endPrecision} = 'month' then (${endOn} + interval '1 month' - interval '1 day')::date else ${endOn} end)`;

export const tireUsagePeriods = pgTable(
  "tire_usage_periods",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    tireSetId: uuid("tire_set_id").notNull(),
    /** The wheels the tires were on during this period (a snapshot). */
    wheelSetId: uuid("wheel_set_id").notNull(),
    /** A month-precision date is stored as the month's first day. */
    startOn: date("start_on", { mode: "string" }).notNull(),
    startPrecision: tireDatePrecision("start_precision").notNull(),
    startKm: integer("start_km"),
    startKmPrecision: recordPrecision("start_km_precision"),
    /** Null end = the open period (the tires on the car now). */
    endOn: date("end_on", { mode: "string" }),
    endPrecision: tireDatePrecision("end_precision"),
    endKm: integer("end_km"),
    endKmPrecision: recordPrecision("end_km_precision"),
    idempotencyKey: uuid("idempotency_key").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "tire_usage_periods_owner_vehicle_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.tireSetId],
      foreignColumns: [tireSets.ownerId, tireSets.vehicleId, tireSets.id],
      name: "tire_usage_periods_owner_tire_set_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.wheelSetId],
      foreignColumns: [wheelSets.ownerId, wheelSets.vehicleId, wheelSets.id],
      name: "tire_usage_periods_owner_wheel_set_fk"
    }).onDelete("restrict"),
    unique("tire_usage_periods_owner_idempotency_unique").on(table.ownerId, table.idempotencyKey),
    // One open period (tires on the car) per vehicle.
    uniqueIndex("tire_usage_periods_one_open_per_vehicle")
      .on(table.ownerId, table.vehicleId)
      .where(sql`${table.endOn} is null`),
    index("tire_usage_periods_owner_tire_set_idx").on(
      table.ownerId,
      table.vehicleId,
      table.tireSetId
    ),
    index("tire_usage_periods_owner_wheel_set_idx").on(
      table.ownerId,
      table.vehicleId,
      table.wheelSetId
    ),
    check(
      "tire_usage_periods_start_date_valid",
      sql`${table.startOn} >= date '1900-01-01' and (${table.startPrecision} = 'exact' or extract(day from ${table.startOn}) = 1)`
    ),
    check(
      "tire_usage_periods_end_date_valid",
      sql`${table.endOn} is null or (${table.endPrecision} = 'exact' or extract(day from ${table.endOn}) = 1)`
    ),
    check(
      "tire_usage_periods_end_consistent",
      sql`(${table.endOn} is null) = (${table.endPrecision} is null) and (${table.endOn} is not null or (${table.endKm} is null and ${table.endKmPrecision} is null))`
    ),
    check(
      "tire_usage_periods_start_km_precision_consistent",
      sql`(${table.startKm} is null) = (${table.startKmPrecision} is null)`
    ),
    check(
      "tire_usage_periods_end_km_precision_consistent",
      sql`(${table.endKm} is null) = (${table.endKmPrecision} is null)`
    ),
    check(
      "tire_usage_periods_km_valid",
      sql`(${table.startKm} is null or ${table.startKm} between 0 and 9999999) and (${table.endKm} is null or ${table.endKm} between 0 and 9999999)`
    ),
    check(
      "tire_usage_periods_date_order",
      sql`${table.endOn} is null or ${periodLatestEnd(table.endOn, table.endPrecision)} >= ${table.startOn}`
    ),
    check(
      "tire_usage_periods_km_order",
      sql`${table.startKm} is null or ${table.endKm} is null or ${table.endKm} >= ${table.startKm}`
    )
  ]
);

export const tireSetAttachments = pgTable(
  "tire_set_attachments",
  {
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    attachmentId: uuid("attachment_id").notNull(),
    tireSetId: uuid("tire_set_id").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    primaryKey({
      name: "tire_set_attachments_pk",
      columns: [table.attachmentId, table.tireSetId]
    }),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.attachmentId],
      foreignColumns: [attachments.ownerId, attachments.vehicleId, attachments.id],
      name: "tire_set_attachments_attachment_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.tireSetId],
      foreignColumns: [tireSets.ownerId, tireSets.vehicleId, tireSets.id],
      name: "tire_set_attachments_tire_set_fk"
    }).onDelete("restrict"),
    index("tire_set_attachments_target_idx").on(table.ownerId, table.vehicleId, table.tireSetId)
  ]
);

/** M9: modification photos and documents (images and PDFs), the M5b join-table pattern. */
export const modificationAttachments = pgTable(
  "modification_attachments",
  {
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    attachmentId: uuid("attachment_id").notNull(),
    modificationId: uuid("modification_id").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    primaryKey({
      name: "modification_attachments_pk",
      columns: [table.attachmentId, table.modificationId]
    }),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.attachmentId],
      foreignColumns: [attachments.ownerId, attachments.vehicleId, attachments.id],
      name: "modification_attachments_attachment_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.modificationId],
      foreignColumns: [modifications.ownerId, modifications.vehicleId, modifications.id],
      name: "modification_attachments_modification_fk"
    }).onDelete("restrict"),
    index("modification_attachments_target_idx").on(
      table.ownerId,
      table.vehicleId,
      table.modificationId
    )
  ]
);

// ---------------------------------------------------------------------------------------------
// Milestone 10a: factory specification (ADR-022). Facts and option codes of how the car left the
// factory, from the owner's BMW CarData archive or entered by hand, plus the BMW vehicle image and
// build-sheet documents linked to the vehicle's factory specification.

export const factorySource = pgEnum("factory_source", ["cardata_archive", "air_report", "owner"]);
export const factoryFactKey = pgEnum("factory_fact_key", [
  "brand",
  "model",
  "series",
  "type_code",
  "body",
  "doors",
  "steering",
  "head_unit",
  "navigation",
  "sunroof",
  "engine",
  "power_kw",
  "transmission",
  "drive",
  "fuel",
  "powertrain",
  "paint",
  "upholstery",
  "production_date",
  "plant",
  "first_delivery_date",
  "first_delivery_to",
  "warranty_start",
  "market_version",
  "engine_number",
  "transmission_number",
  "custom"
]);
export const factoryAttachmentRole = pgEnum("factory_attachment_role", [
  "vehicle_image",
  "document"
]);

/** Trimmed text without control characters, 1–`maximum` characters. */
function boundedText(column: AnyPgColumn, maximum: number) {
  return sql`length(${column}) between 1 and ${sql.raw(String(maximum))} and ${column} = btrim(${column}) and ${column} !~ '[[:cntrl:]]'`;
}

export const factoryFacts = pgTable(
  "factory_facts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    key: factoryFactKey("key").notNull(),
    /** Required for (and only for) custom facts. */
    label: text("label"),
    /** Display text; per-key rules (dates, whole numbers) are checked by the domain. */
    value: text("value").notNull(),
    code: text("code"),
    /** The source's original text; set by the CarData import only. */
    rawValue: text("raw_value"),
    source: factorySource("source").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "factory_facts_owner_vehicle_fk"
    }).onDelete("restrict"),
    unique("factory_facts_owner_vehicle_id_unique").on(table.ownerId, table.vehicleId, table.id),
    uniqueIndex("factory_facts_standard_key_unique")
      .on(table.ownerId, table.vehicleId, table.key)
      .where(sql`${table.key} <> 'custom'`),
    uniqueIndex("factory_facts_custom_label_unique")
      .on(table.ownerId, table.vehicleId, sql`lower(${table.label})`)
      .where(sql`${table.key} = 'custom'`),
    check(
      "factory_facts_label_valid",
      sql`(${table.key} = 'custom') = (${table.label} is not null) and (${table.label} is null or (${boundedText(table.label, 40)}))`
    ),
    check("factory_facts_value_valid", boundedText(table.value, 120)),
    check(
      "factory_facts_code_valid",
      sql`${table.code} is null or (${boundedText(table.code, 10)})`
    ),
    check(
      "factory_facts_raw_value_valid",
      sql`${table.rawValue} is null or (length(${table.rawValue}) between 1 and 200 and ${table.rawValue} !~ '[[:cntrl:]]')`
    ),
    check(
      "factory_facts_raw_value_import_only",
      sql`${table.rawValue} is null or ${table.source} = 'cardata_archive'`
    )
  ]
);

export const factoryOptions = pgTable(
  "factory_options",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    /** Four characters 0–9/A–Z, stored upper-case. */
    code: text("code").notNull(),
    /** The user's name; the catalogue name applies when null. */
    nameOverride: text("name_override"),
    source: factorySource("source").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "factory_options_owner_vehicle_fk"
    }).onDelete("restrict"),
    unique("factory_options_owner_vehicle_code_unique").on(
      table.ownerId,
      table.vehicleId,
      table.code
    ),
    check("factory_options_code_valid", sql`${table.code} ~ '^[0-9A-Z]{4}$'`),
    check(
      "factory_options_name_override_valid",
      sql`${table.nameOverride} is null or (${boundedText(table.nameOverride, 120)})`
    )
  ]
);

/**
 * Files linked to a vehicle's factory specification (the target ID is the vehicle): the vehicle
 * image (at most one per vehicle) and build-sheet documents. The M5b join-table pattern.
 */
export const factoryAttachments = pgTable(
  "factory_attachments",
  {
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    attachmentId: uuid("attachment_id").notNull(),
    role: factoryAttachmentRole("role").notNull(),
    /**
     * BMW's archive or the owner's own picture (M12i); only the vehicle image has one. Empty counts
     * as the archive: a version before M12i, after a rollback, imports a picture without it.
     */
    imageSource: factorySource("image_source"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    primaryKey({ name: "factory_attachments_pk", columns: [table.attachmentId, table.vehicleId] }),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.attachmentId],
      foreignColumns: [attachments.ownerId, attachments.vehicleId, attachments.id],
      name: "factory_attachments_attachment_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "factory_attachments_vehicle_fk"
    }).onDelete("restrict"),
    uniqueIndex("factory_attachments_one_vehicle_image")
      .on(table.ownerId, table.vehicleId)
      .where(sql`${table.role} = 'vehicle_image'`),
    index("factory_attachments_target_idx").on(table.ownerId, table.vehicleId),
    check(
      "factory_attachments_image_source_valid",
      sql`${table.imageSource} is null or (${table.role} = 'vehicle_image' and ${table.imageSource} in ('cardata_archive', 'owner'))`
    )
  ]
);

// ---------------------------------------------------------------------------------------------
// Milestone 10b: gallery (ADR-023). Photos uploaded to the gallery only (record attachments stay
// with their records), albums of references, and the album links. Files are processed WebP full
// images and thumbnails in private storage; the original upload is never kept.

/** One gallery photo: a processed full image and its thumbnail (two private files). */
export const galleryPhotos = pgTable(
  "gallery_photos",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    storageKey: text("storage_key").notNull(),
    thumbnailStorageKey: text("thumbnail_storage_key").notNull(),
    byteSize: integer("byte_size").notNull(),
    thumbnailByteSize: integer("thumbnail_byte_size").notNull(),
    sha256: text("sha256").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    thumbnailWidth: integer("thumbnail_width").notNull(),
    thumbnailHeight: integer("thumbnail_height").notNull(),
    caption: text("caption"),
    /**
     * The camera's wall-clock capture time from EXIF (`DateTimeOriginal`, else
     * `DateTimeDigitized`), deliberately without a time zone: EXIF does not reliably say which
     * zone the camera clock was set to, so the value is kept as the camera showed it.
     */
    takenLocal: timestamp("taken_local", { mode: "string" }),
    /**
     * M10b follow-up (0018): the nearest town to the EXIF GPS position at upload (GeoNames
     * `name`) and its ISO country code; both or neither. The coordinates are never stored.
     */
    placeName: text("place_name"),
    placeCountryCode: text("place_country_code"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "gallery_photos_owner_vehicle_fk"
    }).onDelete("restrict"),
    unique("gallery_photos_owner_vehicle_id_unique").on(table.ownerId, table.vehicleId, table.id),
    unique("gallery_photos_storage_key_unique").on(table.storageKey),
    unique("gallery_photos_thumbnail_storage_key_unique").on(table.thumbnailStorageKey),
    index("gallery_photos_owner_idx").on(table.ownerId),
    index("gallery_photos_owner_vehicle_idx").on(table.ownerId, table.vehicleId),
    check(
      "gallery_photos_storage_keys_valid",
      sql`${table.storageKey} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and ${table.thumbnailStorageKey} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and ${table.storageKey} <> ${table.thumbnailStorageKey}`
    ),
    check(
      "gallery_photos_byte_sizes_valid",
      sql`${table.byteSize} between 1 and ${sql.raw(String(ATTACHMENT_MAX_STORED_BYTES))} and ${table.thumbnailByteSize} between 1 and ${sql.raw(String(ATTACHMENT_MAX_STORED_BYTES))}`
    ),
    check("gallery_photos_sha256_valid", sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
    check(
      "gallery_photos_dimensions_valid",
      sql`${table.width} > 0 and ${table.height} > 0 and ${table.thumbnailWidth} > 0 and ${table.thumbnailHeight} > 0`
    ),
    check(
      "gallery_photos_caption_valid",
      sql`${table.caption} is null or (${boundedText(table.caption, 200)})`
    ),
    check(
      "gallery_photos_taken_local_plausible",
      sql`${table.takenLocal} is null or ${table.takenLocal} >= timestamp '1990-01-01 00:00:00'`
    ),
    check(
      "gallery_photos_place_complete",
      sql`(${table.placeName} is null) = (${table.placeCountryCode} is null)`
    ),
    check(
      "gallery_photos_place_name_valid",
      sql`${table.placeName} is null or (${boundedText(table.placeName, 100)})`
    ),
    check(
      "gallery_photos_place_country_code_valid",
      sql`${table.placeCountryCode} is null or ${table.placeCountryCode} ~ '^[A-Z]{2}$'`
    )
  ]
);

export const galleryAlbums = pgTable(
  "gallery_albums",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    name: text("name").notNull(),
    /** The chosen cover; the composite FK keeps it a photo that is in this album. */
    coverPhotoId: uuid("cover_photo_id"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "gallery_albums_owner_vehicle_fk"
    }).onDelete("restrict"),
    // The cover must be one of the album's own links; clearing it is the repository's job in
    // the transaction that removes the link (NO ACTION is checked at the end of the statement).
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.id, table.coverPhotoId],
      foreignColumns: [
        galleryAlbumPhotos.ownerId,
        galleryAlbumPhotos.vehicleId,
        galleryAlbumPhotos.albumId,
        galleryAlbumPhotos.photoId
      ],
      name: "gallery_albums_cover_in_album_fk"
    }),
    unique("gallery_albums_owner_vehicle_id_unique").on(table.ownerId, table.vehicleId, table.id),
    uniqueIndex("gallery_albums_owner_vehicle_name_unique").on(
      table.ownerId,
      table.vehicleId,
      sql`lower(${table.name})`
    ),
    check("gallery_albums_name_valid", boundedText(table.name, 60))
  ]
);

export const galleryAlbumPhotos = pgTable(
  "gallery_album_photos",
  {
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    albumId: uuid("album_id").notNull(),
    photoId: uuid("photo_id").notNull(),
    addedAt: utcTimestamp("added_at").defaultNow().notNull()
  },
  (table): PgTableExtraConfigValue[] => [
    primaryKey({ name: "gallery_album_photos_pk", columns: [table.albumId, table.photoId] }),
    // Both sides carry owner and vehicle, so a link can never cross vehicles or owners; only the
    // link rows cascade (deleting an album or a photo never deletes the other side).
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.albumId],
      foreignColumns: [galleryAlbums.ownerId, galleryAlbums.vehicleId, galleryAlbums.id],
      name: "gallery_album_photos_album_fk"
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.photoId],
      foreignColumns: [galleryPhotos.ownerId, galleryPhotos.vehicleId, galleryPhotos.id],
      name: "gallery_album_photos_photo_fk"
    }).onDelete("cascade"),
    unique("gallery_album_photos_owner_vehicle_unique").on(
      table.ownerId,
      table.vehicleId,
      table.albumId,
      table.photoId
    ),
    index("gallery_album_photos_photo_idx").on(table.ownerId, table.vehicleId, table.photoId)
  ]
);

// ---------------------------------------------------------------------------------------------
// Milestone 11b: guest links (ADR-025). One read-only link to one vehicle. Only the SHA-256 of the
// secret is stored. A guest's request finds its link with `resolve_guest_link`, then reads under
// the owner's RLS context; nothing else crosses owners.

export const guestLinks = pgTable(
  "guest_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    name: text("name").notNull(),
    /** Lower-case hex SHA-256 of the link's secret; the secret itself is never stored. */
    tokenHash: text("token_hash").notNull(),
    // The choices have no SQL defaults: the API always sets every one.
    includeVin: boolean("include_vin").notNull(),
    includeFactory: boolean("include_factory").notNull(),
    includeHistory: boolean("include_history").notNull(),
    includeMaintenance: boolean("include_maintenance").notNull(),
    includeModifications: boolean("include_modifications").notNull(),
    includeWheelsTires: boolean("include_wheels_tires").notNull(),
    includeCosts: boolean("include_costs").notNull(),
    includeDocuments: boolean("include_documents").notNull(),
    includePhotoPlaces: boolean("include_photo_places").notNull(),
    expiresAt: utcTimestamp("expires_at").notNull(),
    revokedAt: utcTimestamp("revoked_at"),
    viewCount: integer("view_count").default(0).notNull(),
    lastViewedAt: utcTimestamp("last_viewed_at"),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "guest_links_owner_vehicle_fk"
    }).onDelete("restrict"),
    unique("guest_links_owner_vehicle_id_unique").on(table.ownerId, table.vehicleId, table.id),
    unique("guest_links_token_hash_unique").on(table.tokenHash),
    index("guest_links_owner_created_idx").on(table.ownerId, table.createdAt),
    check("guest_links_name_valid", boundedText(table.name, 60)),
    check("guest_links_token_hash_valid", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
    // At most 30 days (in hours, so that a daylight saving change never matters), plus five minutes
    // of tolerance.
    check(
      "guest_links_expiry_valid",
      sql`${table.expiresAt} > ${table.createdAt} and ${table.expiresAt} <= ${table.createdAt} + interval '720 hours 5 minutes'`
    ),
    check("guest_links_view_count_valid", sql`${table.viewCount} >= 0`)
  ]
);

/** The albums a guest link shows; both sides carry owner and vehicle. */
export const guestLinkAlbums = pgTable(
  "guest_link_albums",
  {
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    guestLinkId: uuid("guest_link_id").notNull(),
    albumId: uuid("album_id").notNull()
  },
  (table) => [
    primaryKey({ name: "guest_link_albums_pk", columns: [table.guestLinkId, table.albumId] }),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.guestLinkId],
      foreignColumns: [guestLinks.ownerId, guestLinks.vehicleId, guestLinks.id],
      name: "guest_link_albums_link_fk"
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.albumId],
      foreignColumns: [galleryAlbums.ownerId, galleryAlbums.vehicleId, galleryAlbums.id],
      name: "guest_link_albums_album_fk"
    }).onDelete("cascade"),
    index("guest_link_albums_album_idx").on(table.ownerId, table.vehicleId, table.albumId)
  ]
);

// ---------------------------------------------------------------------------------------------
// Milestone 7: fuel log (ADR-019). Stations are owner-scoped and shared by the owner's vehicles;
// each refuel owns exactly one `fuel` expense, written in the same transaction.

export const fuelChain = pgEnum("fuel_chain", [
  "circle_k",
  "neste",
  "olerex",
  "alexela",
  "terminal",
  "other"
]);
export const fuelGrade = pgEnum("fuel_grade", ["98", "95", "diesel"]);

export const fuelStations = pgTable(
  "fuel_stations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    chain: fuelChain("chain").notNull(),
    /** Trimmed, inner whitespace collapsed, for example "Kvissentali". */
    location: text("location").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    unique("fuel_stations_owner_id_unique").on(table.ownerId, table.id),
    // One station per owner, chain and case-insensitive location.
    uniqueIndex("fuel_stations_owner_chain_location_unique").on(
      table.ownerId,
      table.chain,
      sql`lower(${table.location})`
    ),
    check(
      "fuel_stations_location_valid",
      sql`length(${table.location}) between 1 and 60 and ${table.location} = regexp_replace(btrim(${table.location}), '[[:space:]]+', ' ', 'g') and ${table.location} !~ '[[:cntrl:]]'`
    )
  ]
);

export const refuels = pgTable(
  "refuels",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    stationId: uuid("station_id").notNull(),
    refuelledAt: utcTimestamp("refuelled_at").notNull(),
    grade: fuelGrade("grade").notNull(),
    litres: numeric("litres", { precision: 5, scale: 2 }).notNull(),
    totalCents: integer("total_cents").notNull(),
    /** The refuel's own expense; amount, date and description follow the refuel. */
    expenseId: uuid("expense_id").notNull(),
    /** Always 'fuel' (CHECK); part of the expense FK. Never written by code. */
    expenseCategory: expenseCategory("expense_category").default("fuel").notNull(),
    idempotencyKey: uuid("idempotency_key").notNull(),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "refuels_owner_vehicle_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.stationId],
      foreignColumns: [fuelStations.ownerId, fuelStations.id],
      name: "refuels_owner_station_fk"
    }).onDelete("restrict"),
    // RESTRICT: the expense is deleted with its refuel, never on its own; and its category can
    // never change away from fuel while the refuel exists.
    foreignKey({
      columns: [table.ownerId, table.vehicleId, table.expenseId, table.expenseCategory],
      foreignColumns: [expenses.ownerId, expenses.vehicleId, expenses.id, expenses.category],
      name: "refuels_owner_expense_fk"
    }).onDelete("restrict"),
    unique("refuels_expense_unique").on(table.expenseId),
    unique("refuels_owner_idempotency_unique").on(table.ownerId, table.idempotencyKey),
    unique("refuels_owner_vehicle_id_unique").on(table.ownerId, table.vehicleId, table.id),
    index("refuels_owner_vehicle_time_idx").on(table.ownerId, table.vehicleId, table.refuelledAt),
    index("refuels_owner_station_idx").on(table.ownerId, table.stationId),
    check("refuels_expense_category_fuel", sql`${table.expenseCategory} = 'fuel'`),
    check("refuels_litres_valid", sql`${table.litres} > 0 and ${table.litres} <= 200`),
    check("refuels_total_valid", sql`${table.totalCents} between 1 and 100000`),
    check(
      "refuels_time_plausible",
      sql`${table.refuelledAt} >= timestamptz '1900-01-01 00:00:00+00'`
    )
  ]
);

export const authSchema = {
  user: users,
  session: sessions,
  account: accounts,
  verification: verifications
};

/**
 * Milestone 12a: one row per operational component (`worker`, `backup`) for Administration →
 * Health. Holds no owner data, so it has no owner column and no RLS: access is by grants only
 * (web SELECT; the worker writes its row only through `record_worker_heartbeat`; the backup job
 * writes as the migration owner). Failure codes are bounded identifiers, never messages, paths
 * or secrets.
 */
export const operationsStatus = pgTable(
  "operations_status",
  {
    component: text("component").primaryKey(),
    lastSeenAt: utcTimestamp("last_seen_at"),
    lastSuccessAt: utcTimestamp("last_success_at"),
    lastFailureAt: utcTimestamp("last_failure_at"),
    failureCode: text("failure_code"),
    backupBytes: bigint("backup_bytes", { mode: "number" }),
    version: text("version"),
    /** Reminder emails sent by the last daily run (M12d); only on the `reminders` row. */
    emailsSent: integer("emails_sent"),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    check(
      "operations_status_component_valid",
      sql`${table.component} in ('worker', 'backup', 'reminders', 'data_alarm')`
    ),
    check(
      "operations_status_emails_sent_valid",
      sql`${table.emailsSent} is null or (${table.component} = 'reminders' and ${table.emailsSent} >= 0)`
    ),
    check(
      "operations_status_failure_code_valid",
      // The data alarm (M12f) can hold several codes at once, separated by commas.
      sql`${table.failureCode} is null or ${table.failureCode} ~ '^[a-z][a-z0-9_]{0,47}$' or (${table.component} = 'data_alarm' and ${table.failureCode} ~ '^[a-z][a-z0-9_]{0,47}(,[a-z][a-z0-9_]{0,47}){1,5}$')`
    ),
    check(
      "operations_status_backup_bytes_valid",
      sql`${table.backupBytes} is null or (${table.component} = 'backup' and ${table.backupBytes} >= 0)`
    ),
    check(
      "operations_status_version_valid",
      sql`${table.version} is null or (${table.component} = 'worker' and ${table.version} ~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$')`
    )
  ]
);

// ---------------------------------------------------------------------------------------------
// Milestone 12d (ADR-028): email reminders

/**
 * Which reminder types a user wants. No row means every type is on. `*_changed_at` is when the
 * switch last moved: turning a type back on silences what was triggered meanwhile only if a daily
 * run passed while it was off.
 */
export const reminderPreferences = pgTable("reminder_preferences", {
  ownerId: uuid("owner_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  maintenance: boolean("maintenance").default(true).notNull(),
  maintenanceChangedAt: utcTimestamp("maintenance_changed_at"),
  deadlines: boolean("deadlines").default(true).notNull(),
  deadlinesChangedAt: utcTimestamp("deadlines_changed_at"),
  bmw: boolean("bmw").default(true).notNull(),
  bmwChangedAt: utcTimestamp("bmw_changed_at"),
  createdAt: utcTimestamp("created_at").defaultNow().notNull(),
  updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
});

/**
 * One row per user and local day: the claim that keeps the daily email to one. It holds no message
 * text and no address. `claimed` means that the email is being sent (its records are committed).
 */
export const reminderDigests = pgTable(
  "reminder_digests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    digestOn: date("digest_on", { mode: "string" }).notNull(),
    status: text("status").notNull(),
    attempts: integer("attempts").default(1).notNull(),
    /** Fences one attempt: only the worker that made this claim can finish it. */
    claimToken: uuid("claim_token").notNull(),
    claimExpiresAt: utcTimestamp("claim_expires_at").notNull(),
    /** Resend's idempotency key; an attempt that may have been delivered is repeated with it. */
    deliveryKey: uuid("delivery_key").notNull(),
    nextAttemptAt: utcTimestamp("next_attempt_at"),
    failureCode: text("failure_code"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull(),
    updatedAt: utcTimestamp("updated_at").defaultNow().notNull()
  },
  (table) => [
    unique("reminder_digests_owner_day_unique").on(table.ownerId, table.digestOn),
    unique("reminder_digests_owner_id_unique").on(table.ownerId, table.id),
    check(
      "reminder_digests_status_valid",
      sql`${table.status} in ('claimed', 'sent', 'failed', 'uncertain', 'nothing')`
    ),
    check("reminder_digests_attempts_valid", sql`${table.attempts} between 1 and 6`),
    check(
      "reminder_digests_failure_code_valid",
      sql`${table.failureCode} is null or ${table.failureCode} ~ '^[a-z][a-z0-9_]{0,47}$'`
    )
  ]
);

/**
 * Reminders already sent, one per (user, kind, subject, cycle), so none is sent twice. Without a
 * digest the reminder was silenced when its type was turned back on. The subject (a schedule, an
 * action item or a BMW connection) has no foreign key: a deleted one simply never matches again.
 */
export const reminderRecords = pgTable(
  "reminder_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").notNull(),
    vehicleId: uuid("vehicle_id").notNull(),
    kind: text("kind").notNull(),
    subjectId: uuid("subject_id").notNull(),
    cycleKey: text("cycle_key").notNull(),
    /** The local day of the email (or, when silenced, the day it counts from). */
    recordedOn: date("recorded_on", { mode: "string" }).notNull(),
    digestId: uuid("digest_id"),
    createdAt: utcTimestamp("created_at").defaultNow().notNull()
  },
  (table) => [
    foreignKey({
      columns: [table.ownerId, table.vehicleId],
      foreignColumns: [vehicles.ownerId, vehicles.id],
      name: "reminder_records_owner_vehicle_fk"
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.ownerId, table.digestId],
      foreignColumns: [reminderDigests.ownerId, reminderDigests.id],
      name: "reminder_records_owner_digest_fk"
    }).onDelete("cascade"),
    unique("reminder_records_once_unique").on(
      table.ownerId,
      table.kind,
      table.subjectId,
      table.cycleKey
    ),
    index("reminder_records_owner_vehicle_idx").on(table.ownerId, table.vehicleId),
    index("reminder_records_owner_digest_idx").on(table.ownerId, table.digestId),
    check(
      "reminder_records_kind_valid",
      sql`${table.kind} in ('maintenance_approaching', 'maintenance_due', 'deadline_approaching', 'deadline_due', 'bmw_reauthorization', 'bmw_reauthorization_followup', 'bmw_sign_in_unfinished', 'bmw_sign_in_unfinished_followup')`
    ),
    check("reminder_records_cycle_key_valid", sql`${table.cycleKey} ~ '^[a-z0-9:|-]{1,80}$'`)
  ]
);
