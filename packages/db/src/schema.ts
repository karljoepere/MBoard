import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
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
    nickname: text("nickname").notNull(),
    registrationNumber: text("registration_number"),
    vin: text("vin"),
    model: text("model"),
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
    check("vehicles_nickname_not_blank", sql`length(btrim(${table.nickname})) between 1 and 80`),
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

export const authSchema = {
  user: users,
  session: sessions,
  account: accounts,
  verification: verifications
};
