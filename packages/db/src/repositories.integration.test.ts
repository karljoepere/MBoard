import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { VehicleWrite } from "@mboard/domain";

import { createDatabase } from "./client";
import { readDatabaseEnvironment } from "./config";
import { GarageRepository, InvitationRepository, OdometerRepository } from "./repositories";
import { odometerReadings, users } from "./schema";

const environment = readDatabaseEnvironment();
const migrationUrl = environment.DATABASE_MIGRATION_URL;
if (!migrationUrl) throw new Error("Integration tests require DATABASE_MIGRATION_URL.");

const runtime = createDatabase(environment.DATABASE_URL);
const administrative = createDatabase(migrationUrl);
const garage = new GarageRepository(runtime.db);
const odometer = new OdometerRepository(runtime.db);
const invitations = new InvitationRepository(runtime.db);

const ownerA = randomUUID();
const ownerB = randomUUID();
const administrator = randomUUID();

const minimalVehicle = (nickname: string): VehicleWrite => ({
  nickname,
  registrationNumber: null,
  vin: null,
  model: null,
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
      emailVerified: true
    },
    {
      id: ownerB,
      email: "owner-b@example.invalid",
      name: "Synthetic Owner B",
      emailVerified: true
    },
    {
      id: administrator,
      email: "admin@example.invalid",
      name: "Synthetic Administrator",
      emailVerified: true,
      role: "administrator"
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

    expect(vehicleA.model).toBeNull();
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
    expect(updatedA?.nickname).toBe("A car updated");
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
});

describe("manual odometer", () => {
  it("preserves history, validates ownership, and quarantines chronological inconsistencies", async () => {
    const vehicle = await garage.create(ownerA, minimalVehicle("Odometer car"));
    const first = await odometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicle.id,
      km: 50_000,
      measuredAt: new Date("2026-01-01T10:00:00Z")
    });
    const inconsistent = await odometer.addManual({
      ownerId: ownerA,
      vehicleId: vehicle.id,
      km: 49_000,
      measuredAt: new Date("2026-02-01T10:00:00Z")
    });

    expect(first?.reviewStatus).toBe("accepted");
    expect(inconsistent?.reviewStatus).toBe("needs_review");
    expect(await odometer.history(ownerA, vehicle.id)).toHaveLength(2);
    expect((await odometer.latestApplicable(ownerA, vehicle.id))?.km).toBe(50_000);
    expect(
      await odometer.addManual({
        ownerId: ownerB,
        vehicleId: vehicle.id,
        km: 60_000,
        measuredAt: new Date("2026-03-01T10:00:00Z")
      })
    ).toBeNull();
    await expect(
      odometer.addManual({
        ownerId: ownerA,
        vehicleId: vehicle.id,
        km: -1,
        measuredAt: new Date("2026-04-01T10:00:00Z")
      })
    ).rejects.toThrow();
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
});
