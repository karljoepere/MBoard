import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { VehicleWrite } from "@mboard/domain";

import { createDatabase } from "./client";
import { readDatabaseEnvironment } from "./config";
import {
  GarageRepository,
  IdentityRepository,
  InvitationRepository,
  MAX_MANUAL_ODOMETER_FUTURE_SKEW_MS,
  OdometerRepository
} from "./repositories";
import { invitations as invitationRows, odometerReadings, users } from "./schema";

const environment = readDatabaseEnvironment();
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl) throw new Error("Integration tests require DATABASE_MIGRATION_URL.");

const runtime = createDatabase(environment.DATABASE_URL);
const administrative = createDatabase(migrationUrl);
const garage = new GarageRepository(runtime.db);
const odometer = new OdometerRepository(runtime.db);
const invitations = new InvitationRepository(runtime.db);
const identities = new IdentityRepository(runtime.db);

const ownerA = randomUUID();
const ownerB = randomUUID();
const administrator = randomUUID();
const archiveOwner = randomUUID();
const concurrentOwner = randomUUID();

const minimalVehicle = (model: string): VehicleWrite => ({
  registrationNumber: null,
  vin: null,
  model,
  chassis: null,
  modelYear: null,
  engine: null,
  fuelType: null,
  preferredFuelGrade: null,
  fuelTankLiters: null,
  acquiredOn: null,
  acquisitionKm: null,
  acquisitionPriceEurCents: null
});

beforeAll(async () => {
  await administrative.db.insert(users).values([
    {
      id: ownerA,
      email: "owner-a@example.invalid",
      name: "Synthetic Owner A",
      emailVerified: true,
      applicationAccessEnabled: true
    },
    {
      id: ownerB,
      email: "owner-b@example.invalid",
      name: "Synthetic Owner B",
      emailVerified: true,
      applicationAccessEnabled: true
    },
    {
      id: administrator,
      email: "admin@example.invalid",
      name: "Synthetic Administrator",
      emailVerified: true,
      role: "administrator",
      applicationAccessEnabled: true
    },
    {
      id: archiveOwner,
      email: "archive-owner@example.invalid",
      name: "Synthetic Archive Owner",
      emailVerified: true,
      applicationAccessEnabled: true
    },
    {
      id: concurrentOwner,
      email: "concurrent-owner@example.invalid",
      name: "Synthetic Concurrent Owner",
      emailVerified: true,
      applicationAccessEnabled: true
    }
  ]);
});

afterAll(async () => {
  await Promise.all([runtime.pool.end(), administrative.pool.end()]);
});

describe("tenant-scoped garage repositories and RLS", () => {
  it("keeps unknown vehicle values null and denies cross-tenant read, edit, archive and selection", async () => {
    const vehicleA = await garage.create(ownerA, minimalVehicle("A car"));
    const vehicleB = await garage.create(ownerB, minimalVehicle("B car"));

    expect(vehicleA.model).toBe("A car");
    expect(vehicleA.acquisitionKm).toBeNull();
    expect(await garage.find(ownerA, vehicleB.id)).toBeNull();
    expect(await garage.update(ownerA, vehicleB.id, minimalVehicle("forged"))).toBeNull();
    expect(await garage.archive(ownerA, vehicleB.id)).toBe(false);
    expect(await garage.select(ownerA, vehicleB.id)).toBe(false);
    expect((await garage.selected(ownerA))?.id).toBe(vehicleA.id);

    const updatedA = await garage.update(ownerA, vehicleA.id, {
      ...minimalVehicle("A car updated"),
      acquisitionKm: 0
    });
    expect(updatedA?.model).toBe("A car updated");
    expect(updatedA?.acquisitionKm).toBe(0);
    const secondA = await garage.create(ownerA, minimalVehicle("A second car"));
    expect(await garage.select(ownerA, secondA.id)).toBe(true);
    expect((await garage.selected(ownerA))?.id).toBe(secondA.id);
    expect(await garage.archive(ownerA, secondA.id)).toBe(true);
    expect((await garage.selected(ownerA))?.id).toBe(vehicleA.id);

    const rawRows = await runtime.db.select().from(users);
    expect(rawRows.length).toBeGreaterThanOrEqual(3);
    const leakedVehicles = await runtime.db.execute(sql`select id from vehicles`);
    expect(leakedVehicles.rows).toHaveLength(0);
  });

  it("does not grant an administrator access to another owner's vehicle", async () => {
    const vehicle = await garage.create(ownerB, minimalVehicle("Private B car"));
    expect(await garage.find(administrator, vehicle.id)).toBeNull();
    expect(await garage.archive(administrator, vehicle.id)).toBe(false);
  });

  it("rejects a forged cross-tenant child write at the database policy boundary", async () => {
    const vehicle = await garage.create(ownerB, minimalVehicle("RLS target"));
    await expect(
      runtime.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('mboard.owner_id', ${ownerA}, true)`);
        await tx.insert(odometerReadings).values({
          ownerId: ownerB,
          vehicleId: vehicle.id,
          km: 10,
          measuredAt: new Date(),
          provenance: "manual",
          createdByUserId: ownerA
        });
      })
    ).rejects.toThrow();
  });

  it("preserves non-archived selection and replaces it only when necessary", async () => {
    const first = await garage.create(archiveOwner, minimalVehicle("Archive first"));
    const second = await garage.create(archiveOwner, minimalVehicle("Archive second"));
    const third = await garage.create(archiveOwner, minimalVehicle("Archive third"));

    expect(await garage.select(archiveOwner, second.id)).toBe(true);
    expect(await garage.archive(archiveOwner, third.id)).toBe(true);
    expect((await garage.selected(archiveOwner))?.id).toBe(second.id);

    expect(await garage.archive(archiveOwner, second.id)).toBe(true);
    expect((await garage.selected(archiveOwner))?.id).toBe(first.id);

    expect(await garage.archive(archiveOwner, first.id)).toBe(true);
    expect(await garage.selected(archiveOwner)).toBeNull();
  });

  it("serializes concurrent selection and archiving without a stale preference", async () => {
    const first = await garage.create(concurrentOwner, minimalVehicle("Concurrent first"));
    const second = await garage.create(concurrentOwner, minimalVehicle("Concurrent second"));
    const third = await garage.create(concurrentOwner, minimalVehicle("Concurrent third"));
    await garage.select(concurrentOwner, second.id);

    const [archived, selected] = await Promise.all([
      garage.archive(concurrentOwner, second.id),
      garage.select(concurrentOwner, third.id)
    ]);

    expect(archived).toBe(true);
    expect(selected).toBe(true);
    expect((await garage.selected(concurrentOwner))?.id).toBe(third.id);
    expect((await garage.find(concurrentOwner, first.id))?.archivedAt).toBeNull();
  });
});

describe("manual odometer", () => {
  it("deduplicates exact submissions and deterministically flags timestamp and chronology conflicts", async () => {
    const vehicle = await garage.create(ownerA, minimalVehicle("Odometer car"));
    const now = new Date("2026-11-26T12:00:00Z");
    const first = await odometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicle.id,
      km: 50_000,
      measuredAt: new Date("2026-01-01T10:00:00Z"),
      now
    });
    const later = await odometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicle.id,
      km: 55_000,
      measuredAt: new Date("2026-03-01T10:00:00Z"),
      now
    });
    const historical = await odometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicle.id,
      km: 52_000,
      measuredAt: new Date("2026-02-01T10:00:00Z"),
      now
    });
    const duplicate = await odometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicle.id,
      km: 52_000,
      measuredAt: new Date("2026-02-01T10:00:00Z"),
      now
    });
    const identicalTimestampConflict = await odometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicle.id,
      km: 52_001,
      measuredAt: new Date("2026-02-01T10:00:00Z"),
      now
    });
    const chronologyConflict = await odometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicle.id,
      km: 54_000,
      measuredAt: new Date("2026-04-01T10:00:00Z"),
      now
    });

    expect(first?.reading.reviewStatus).toBe("accepted");
    expect(later?.reading.reviewStatus).toBe("accepted");
    expect(historical?.reading.reviewStatus).toBe("accepted");
    expect(duplicate).toEqual({ reading: historical?.reading, created: false });
    expect(identicalTimestampConflict?.reading.reviewStatus).toBe("needs_review");
    expect(chronologyConflict?.reading.reviewStatus).toBe("needs_review");
    expect(await odometer.history(ownerA, vehicle.id)).toHaveLength(5);
    expect((await odometer.latestApplicable(ownerA, vehicle.id))?.km).toBe(55_000);
    expect(
      await odometer.addManual({
        ownerId: ownerB,
        vehicleId: vehicle.id,
        km: 60_000,
        measuredAt: new Date("2026-03-01T10:00:00Z"),
        now
      })
    ).toBeNull();
    await expect(
      odometer.addManual({
        ownerId: ownerA,
        vehicleId: vehicle.id,
        km: -1,
        measuredAt: new Date("2026-05-01T10:00:00Z"),
        now
      })
    ).rejects.toThrow();
    await expect(
      odometer.addManual({
        ownerId: ownerA,
        vehicleId: vehicle.id,
        km: 60_000,
        measuredAt: new Date(now.getTime() + MAX_MANUAL_ODOMETER_FUTURE_SKEW_MS + 1),
        now
      })
    ).rejects.toThrow(/future/i);
  });
});

describe("invitations", () => {
  it("allows one concurrent reservation and prevents replay, revocation and expiry", async () => {
    const invitation = await invitations.issue({
      email: "invitee@example.invalid",
      expiresAt: new Date(Date.now() + 60_000),
      inviterUserId: administrator
    });
    const now = new Date();
    const [one, two] = await Promise.all([
      invitations.reserve({ email: invitation.email, token: invitation.token, now }),
      invitations.reserve({ email: invitation.email, token: invitation.token, now })
    ]);
    const reservation = one ?? two;
    expect([one, two].filter(Boolean)).toHaveLength(1);
    expect(reservation).not.toBeNull();

    const inviteeId = randomUUID();
    await administrative.db.insert(users).values({
      id: inviteeId,
      email: "invitee@example.invalid",
      name: "Synthetic Invitee",
      emailVerified: false
    });
    expect(
      await invitations.consume({
        invitationId: reservation!.invitationId,
        redemptionId: reservation!.redemptionId,
        userId: inviteeId,
        now: new Date()
      })
    ).toBe(true);
    expect((await identities.getPrincipal(inviteeId))?.userId).toBe(inviteeId);
    expect(
      await invitations.reserve({
        email: invitation.email,
        token: invitation.token,
        now: new Date()
      })
    ).toBeNull();

    const revoked = await invitations.issue({
      email: "revoked@example.invalid",
      expiresAt: new Date(Date.now() + 60_000),
      inviterUserId: administrator
    });
    expect(await invitations.revoke(revoked.id, administrator)).toBe(true);
    expect(
      await invitations.reserve({ email: revoked.email, token: revoked.token, now: new Date() })
    ).toBeNull();

    const expired = await invitations.issue({
      email: "expired@example.invalid",
      expiresAt: new Date(Date.now() - 1_000),
      inviterUserId: administrator
    });
    expect(
      await invitations.reserve({ email: expired.email, token: expired.token, now: new Date() })
    ).toBeNull();
  });

  it("keeps failed, expired, revoked, and mismatched registrations unadmitted", async () => {
    const invitation = await invitations.issue({
      email: "pending@example.invalid",
      expiresAt: new Date(Date.now() + 60_000),
      inviterUserId: administrator
    });
    const reservation = await invitations.reserve({
      email: invitation.email,
      token: invitation.token,
      now: new Date()
    });
    expect(reservation).not.toBeNull();
    const pendingUserId = randomUUID();
    await administrative.db.insert(users).values({
      id: pendingUserId,
      email: invitation.email,
      name: "Synthetic Pending User",
      emailVerified: true
    });
    expect(await invitations.revoke(invitation.id, administrator)).toBe(true);
    expect(
      await invitations.consume({
        invitationId: invitation.id,
        redemptionId: reservation!.redemptionId,
        userId: pendingUserId,
        now: new Date()
      })
    ).toBe(false);
    expect(await identities.getPrincipal(pendingUserId)).toBeNull();

    const expiring = await invitations.issue({
      email: "expires-during-registration@example.invalid",
      expiresAt: new Date(Date.now() + 30_000),
      inviterUserId: administrator
    });
    const reservedAt = new Date();
    const expiringReservation = await invitations.reserve({
      email: expiring.email,
      token: expiring.token,
      now: reservedAt
    });
    const expiringUserId = randomUUID();
    await administrative.db.insert(users).values({
      id: expiringUserId,
      email: expiring.email,
      name: "Synthetic Expiring User",
      emailVerified: true
    });
    expect(
      await invitations.consume({
        invitationId: expiring.id,
        redemptionId: expiringReservation!.redemptionId,
        userId: expiringUserId,
        now: new Date(expiring.expiresAt.getTime() + 1)
      })
    ).toBe(false);
    expect(await identities.getPrincipal(expiringUserId)).toBeNull();

    const mismatch = await invitations.issue({
      email: "intended@example.invalid",
      expiresAt: new Date(Date.now() + 60_000),
      inviterUserId: administrator
    });
    const mismatchReservation = await invitations.reserve({
      email: mismatch.email,
      token: mismatch.token,
      now: new Date()
    });
    const mismatchedUserId = randomUUID();
    await administrative.db.insert(users).values({
      id: mismatchedUserId,
      email: "different@example.invalid",
      name: "Synthetic Mismatched User",
      emailVerified: true
    });
    expect(
      await invitations.consume({
        invitationId: mismatch.id,
        redemptionId: mismatchReservation!.redemptionId,
        userId: mismatchedUserId,
        now: new Date()
      })
    ).toBe(false);
    expect(await identities.getPrincipal(mismatchedUserId)).toBeNull();
  });

  it("serializes concurrent revocation and admission as one terminal outcome", async () => {
    const invitation = await invitations.issue({
      email: "revocation-race@example.invalid",
      expiresAt: new Date(Date.now() + 60_000),
      inviterUserId: administrator
    });
    const reservation = await invitations.reserve({
      email: invitation.email,
      token: invitation.token,
      now: new Date()
    });
    const userId = randomUUID();
    await administrative.db.insert(users).values({
      id: userId,
      email: invitation.email,
      name: "Synthetic Race User",
      emailVerified: true
    });

    const [consumed, revoked] = await Promise.all([
      invitations.consume({
        invitationId: invitation.id,
        redemptionId: reservation!.redemptionId,
        userId,
        now: new Date()
      }),
      invitations.revoke(invitation.id, administrator)
    ]);

    expect(Number(consumed) + Number(revoked)).toBe(1);
    expect(Boolean(await identities.getPrincipal(userId))).toBe(consumed);
    const [stored] = await administrative.db
      .select({ consumedAt: invitationRows.consumedAt, revokedAt: invitationRows.revokedAt })
      .from(invitationRows)
      .where(eq(invitationRows.id, invitation.id));
    expect(Boolean(stored?.consumedAt)).toBe(consumed);
    expect(Boolean(stored?.revokedAt)).toBe(revoked);
  });

  it("allows explicit cleanup and retry of an interrupted unadmitted registration", async () => {
    const userId = randomUUID();
    const email = "interrupted@example.invalid";
    await administrative.db.insert(users).values({
      id: userId,
      email,
      name: "Synthetic Interrupted User",
      emailVerified: true
    });
    expect(await identities.isEmailAdmitted(email)).toBe(false);
    expect(await identities.getPrincipal(userId)).toBeNull();

    await identities.deleteUnadmittedRegistrationByEmail(email);
    const [remaining] = await administrative.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId));
    expect(remaining).toBeUndefined();
  });
});

describe("runtime database privileges", () => {
  it("uses explicit least-privilege grants while RLS remains the content boundary", async () => {
    const privileges = await runtime.db.execute<{
      audit_insert: boolean;
      audit_delete: boolean;
      odometer_insert: boolean;
      odometer_update: boolean;
      odometer_delete: boolean;
      odometer_columns: string;
      worker_odometer_columns: string | null;
      users_delete: boolean;
    }>(sql`select
      has_table_privilege(current_user, 'audit_records', 'INSERT') as audit_insert,
      has_table_privilege(current_user, 'audit_records', 'DELETE') as audit_delete,
      has_table_privilege(current_user, 'odometer_readings', 'INSERT') as odometer_insert,
      has_table_privilege(current_user, 'odometer_readings', 'UPDATE') as odometer_update,
      has_table_privilege(current_user, 'odometer_readings', 'DELETE') as odometer_delete,
      (select string_agg(attname, ',' order by attname) from pg_attribute
        where attrelid = 'odometer_readings'::regclass and attnum > 0 and not attisdropped
          and has_column_privilege(current_user, attrelid, attnum, 'UPDATE')) as odometer_columns,
      (select string_agg(attname, ',' order by attname) from pg_attribute
        where attrelid = 'odometer_readings'::regclass and attnum > 0 and not attisdropped
          and has_column_privilege('mboard_test_worker', attrelid, attnum, 'UPDATE')) as worker_odometer_columns,
      has_table_privilege(current_user, 'users', 'DELETE') as users_delete`);
    expect(privileges.rows[0]).toEqual({
      audit_insert: true,
      audit_delete: false,
      odometer_insert: true,
      odometer_update: false,
      odometer_delete: false,
      // M12h: only the review of a reading.
      odometer_columns: "rejected_at,rejected_by_user_id,review_status",
      worker_odometer_columns: null,
      users_delete: true
    });
  });
});

describe("first administrator admission", () => {
  it("atomically admits exactly one administrator under concurrent bootstrap attempts", async () => {
    const firstCandidate = randomUUID();
    const secondCandidate = randomUUID();
    const existingAdministrators = await administrative.pool.query<{ id: string }>(
      "update users set role = 'member' where role = 'administrator' and application_access_enabled = true returning id"
    );
    await administrative.pool.query(
      "insert into users (id, name, email, email_verified) values ($1, 'Bootstrap One', 'bootstrap-one@example.invalid', true), ($2, 'Bootstrap Two', 'bootstrap-two@example.invalid', true)",
      [firstCandidate, secondCandidate]
    );
    try {
      const results = await Promise.all([
        identities.promoteFirstAdministrator(firstCandidate),
        identities.promoteFirstAdministrator(secondCandidate)
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      const winner = results[0] ? firstCandidate : secondCandidate;
      const loser = results[0] ? secondCandidate : firstCandidate;
      expect((await identities.getPrincipal(winner))?.role).toBe("administrator");
      expect(await identities.getPrincipal(loser)).toBeNull();
    } finally {
      await administrative.pool.query("delete from users where id in ($1, $2)", [
        firstCandidate,
        secondCandidate
      ]);
      await administrative.pool.query(
        "update users set role = 'administrator', application_access_enabled = true where id = any($1::uuid[])",
        [existingAdministrators.rows.map(({ id }) => id)]
      );
    }
  });
});
