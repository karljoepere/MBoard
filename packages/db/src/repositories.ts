import { createHash, randomBytes, randomUUID } from "node:crypto";

import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  type SQL
} from "drizzle-orm";
import {
  OdometerJumpError,
  RecordChangedError,
  VinPolicyError,
  acceptableAfterCorrection,
  decideVinChange,
  fitsChronology,
  odometerJump,
  recordChanged,
  type ApplicationPrincipal,
  type OdometerNeighbours,
  type OdometerReviewResult,
  type VehicleUpdateOptions,
  type VehicleWrite
} from "@mboard/domain";

import { everAdmitted } from "./access-repository";
import type { MBoardDatabase, MBoardTransaction } from "./client";
import {
  auditRecords,
  bmwVehicleLinks,
  developmentEmails,
  invitations,
  odometerReadings,
  selectedVehiclePreferences,
  users,
  vehicles
} from "./schema";

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export const MAX_MANUAL_ODOMETER_FUTURE_SKEW_MS = 5 * 60 * 1000;

export class IdentityRepository {
  constructor(private readonly db: MBoardDatabase) {}

  async getPrincipal(userId: string): Promise<ApplicationPrincipal | null> {
    const [user] = await this.db
      .select({ userId: users.id, role: users.role, email: users.email })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.applicationAccessEnabled, true)))
      .limit(1);
    return user ?? null;
  }

  /**
   * The admitted user with this email (case-insensitive), as a principal; `null` for an unknown or
   * not admitted email. Used by owner-run CLIs such as the M5c history importer.
   */
  async principalByEmail(email: string): Promise<ApplicationPrincipal | null> {
    const [user] = await this.db
      .select({ userId: users.id, role: users.role, email: users.email })
      .from(users)
      .where(
        and(
          sql`lower(${users.email}) = ${email.trim().toLowerCase()}`,
          eq(users.applicationAccessEnabled, true)
        )
      )
      .limit(1);
    return user ?? null;
  }

  async isEmailAdmitted(email: string): Promise<boolean> {
    const [user] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          sql`lower(${users.email}) = ${email.trim().toLowerCase()}`,
          eq(users.applicationAccessEnabled, true)
        )
      )
      .limit(1);
    return Boolean(user);
  }

  async deleteUnadmittedRegistration(userId: string): Promise<void> {
    await this.db
      .delete(users)
      .where(and(eq(users.id, userId), eq(users.applicationAccessEnabled, false)));
  }

  /**
   * Clears a registration that was never finished. An account whose access was withdrawn is not one
   * of those: it and its data stay (M12g).
   */
  async deleteUnadmittedRegistrationByEmail(email: string): Promise<void> {
    await this.db
      .delete(users)
      .where(
        and(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`, sql`not ${everAdmitted}`)
      );
  }

  async promoteFirstAdministrator(userId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`lock table ${users} in share row exclusive mode`);
      const [existing] = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.role, "administrator"), eq(users.applicationAccessEnabled, true)))
        .limit(1);
      if (existing) return false;
      const [promoted] = await tx
        .update(users)
        .set({
          applicationAccessEnabled: true,
          role: "administrator",
          updatedAt: new Date()
        })
        .where(and(eq(users.id, userId), eq(users.applicationAccessEnabled, false)))
        .returning({ id: users.id });
      if (promoted) {
        await tx.insert(auditRecords).values({
          ownerId: userId,
          actorUserId: userId,
          action: "administrator.bootstrapped",
          entityType: "user",
          entityId: userId,
          safeSummary: "First local administrator account was bootstrapped."
        });
      }
      return Boolean(promoted);
    });
  }
}

export class InvitationRepository {
  constructor(private readonly db: MBoardDatabase) {}

  async issue(input: { email: string; expiresAt: Date; inviterUserId: string }) {
    const token = randomBytes(32).toString("base64url");
    const [invitation] = await this.db.transaction(async (tx) => {
      const inserted = await tx
        .insert(invitations)
        .values({
          email: input.email,
          expiresAt: input.expiresAt,
          invitedByUserId: input.inviterUserId,
          tokenHash: hash(token)
        })
        .returning({
          id: invitations.id,
          email: invitations.email,
          expiresAt: invitations.expiresAt
        });
      await tx.insert(auditRecords).values({
        actorUserId: input.inviterUserId,
        action: "invitation.issued",
        entityId: inserted[0]?.id,
        entityType: "invitation",
        safeSummary: "Administrator issued an invitation."
      });
      return inserted;
    });
    if (!invitation) throw new Error("Invitation insert did not return a row.");
    return { ...invitation, token };
  }

  async reserve(input: { email: string; token: string; now: Date; durationSeconds?: number }) {
    const redemptionId = randomUUID();
    const reservedUntil = new Date(input.now.getTime() + (input.durationSeconds ?? 300) * 1000);
    const [row] = await this.db
      .update(invitations)
      .set({ redemptionId, redemptionReservedUntil: reservedUntil })
      .where(
        and(
          eq(invitations.email, input.email),
          eq(invitations.tokenHash, hash(input.token)),
          gt(invitations.expiresAt, input.now),
          isNull(invitations.revokedAt),
          isNull(invitations.consumedAt),
          or(
            isNull(invitations.redemptionReservedUntil),
            lt(invitations.redemptionReservedUntil, input.now)
          )
        )
      )
      .returning({ id: invitations.id });
    return row ? { invitationId: row.id, redemptionId } : null;
  }

  async release(redemptionId: string): Promise<void> {
    await this.db
      .update(invitations)
      .set({ redemptionId: null, redemptionReservedUntil: null })
      .where(and(eq(invitations.redemptionId, redemptionId), isNull(invitations.consumedAt)));
  }

  async consume(input: { invitationId: string; redemptionId: string; userId: string; now: Date }) {
    return this.db.transaction(async (tx) => {
      const [candidate] = await tx
        .select({ email: invitations.email })
        .from(invitations)
        .where(
          and(
            eq(invitations.id, input.invitationId),
            eq(invitations.redemptionId, input.redemptionId),
            isNull(invitations.revokedAt),
            isNull(invitations.consumedAt),
            gt(invitations.expiresAt, input.now)
          )
        )
        .for("update")
        .limit(1);
      if (!candidate) return false;

      const [admitted] = await tx
        .update(users)
        .set({ applicationAccessEnabled: true, updatedAt: input.now })
        .where(
          and(
            eq(users.id, input.userId),
            sql`lower(${users.email}) = ${candidate.email}`,
            eq(users.applicationAccessEnabled, false)
          )
        )
        .returning({ id: users.id });
      if (!admitted) return false;

      await tx
        .update(invitations)
        .set({
          consumedAt: input.now,
          consumedByUserId: input.userId,
          redemptionId: null,
          redemptionReservedUntil: null
        })
        .where(eq(invitations.id, input.invitationId));
      await tx.insert(auditRecords).values({
        ownerId: input.userId,
        actorUserId: input.userId,
        action: "invitation.consumed",
        entityId: input.invitationId,
        entityType: "invitation",
        safeSummary: "Invitation was redeemed and application access was enabled."
      });
      return true;
    });
  }

  async revoke(invitationId: string, administratorId: string, now = new Date()): Promise<boolean> {
    const [row] = await this.db.transaction(async (tx) => {
      const revoked = await tx
        .update(invitations)
        .set({ revokedAt: now, redemptionId: null, redemptionReservedUntil: null })
        .where(
          and(
            eq(invitations.id, invitationId),
            isNull(invitations.consumedAt),
            isNull(invitations.revokedAt)
          )
        )
        .returning({ id: invitations.id });
      if (revoked[0]) {
        await tx.insert(auditRecords).values({
          actorUserId: administratorId,
          action: "invitation.revoked",
          entityId: invitationId,
          entityType: "invitation",
          safeSummary: "Administrator revoked an invitation."
        });
      }
      return revoked;
    });
    return Boolean(row);
  }

  async listForAdministration() {
    return this.db
      .select({
        id: invitations.id,
        email: invitations.email,
        expiresAt: invitations.expiresAt,
        revokedAt: invitations.revokedAt,
        consumedAt: invitations.consumedAt,
        createdAt: invitations.createdAt
      })
      .from(invitations)
      .orderBy(desc(invitations.createdAt));
  }
}

/**
 * The VIN-lock rule, shared by the authoritative update check and the read-side lock status: a
 * vehicle's VIN is verified and locked when it has any personal-mode BMW link row, enabled or
 * disabled. Mock links never lock.
 */
function vinLockingLinks(ownerId: string) {
  return and(eq(bmwVehicleLinks.ownerId, ownerId), eq(bmwVehicleLinks.providerMode, "personal"));
}

export class GarageRepository {
  constructor(private readonly db: MBoardDatabase) {}

  /**
   * IDs of the owner's vehicles whose VIN is locked, for presentation only (My Garage shows the VIN
   * read-only). `update` re-checks the same rule inside its identity lock and stays authoritative.
   */
  async vinLockedVehicleIds(ownerId: string): Promise<string[]> {
    const rows = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .selectDistinct({ vehicleId: bmwVehicleLinks.vehicleId })
        .from(bmwVehicleLinks)
        .where(vinLockingLinks(ownerId));
    });
    return rows.map((row) => row.vehicleId);
  }

  async list(ownerId: string, includeArchived = false) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .select()
        .from(vehicles)
        .where(
          and(
            eq(vehicles.ownerId, ownerId),
            includeArchived ? undefined : isNull(vehicles.archivedAt)
          )
        )
        .orderBy(asc(vehicles.createdAt));
    });
  }

  async find(ownerId: string, vehicleId: string) {
    const [vehicle] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .select()
        .from(vehicles)
        .where(and(eq(vehicles.ownerId, ownerId), eq(vehicles.id, vehicleId)))
        .limit(1);
    });
    return vehicle ?? null;
  }

  async create(ownerId: string, input: VehicleWrite) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${ownerId}, 0))`);
      const [vehicle] = await tx
        .insert(vehicles)
        .values({ ownerId, ...input })
        .returning();
      if (!vehicle) throw new Error("Vehicle insert did not return a row.");
      await tx
        .insert(selectedVehiclePreferences)
        .values({ ownerId, vehicleId: vehicle.id })
        .onConflictDoNothing({ target: selectedVehiclePreferences.ownerId });
      await tx.insert(auditRecords).values({
        ownerId,
        actorUserId: ownerId,
        vehicleId: vehicle.id,
        action: "vehicle.created",
        entityType: "vehicle",
        entityId: vehicle.id,
        safeSummary: "Owner created a vehicle."
      });
      return vehicle;
    });
  }

  /**
   * Updates vehicle identity under the VIN policy: a VIN verified by any personal BMW link row
   * (enabled or disabled) is locked, and changing an existing unverified VIN requires
   * `confirmVinCorrection`. A rejected change throws `VinPolicyError` and writes nothing.
   */
  async update(
    ownerId: string,
    vehicleId: string,
    input: VehicleWrite,
    options: VehicleUpdateOptions = {}
  ) {
    const [vehicle] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${ownerId}:${vehicleId}:identity`}, 0))`
      );
      const [current] = await tx
        .select({ vin: vehicles.vin, updatedAt: vehicles.updatedAt })
        .from(vehicles)
        .where(
          and(
            eq(vehicles.ownerId, ownerId),
            eq(vehicles.id, vehicleId),
            isNull(vehicles.archivedAt)
          )
        )
        .for("update")
        .limit(1);
      if (!current) return [];
      if (recordChanged(current, options.expectedUpdatedAt)) throw new RecordChangedError();
      const [personalLink] = await tx
        .select({ id: bmwVehicleLinks.id })
        .from(bmwVehicleLinks)
        .where(and(vinLockingLinks(ownerId), eq(bmwVehicleLinks.vehicleId, vehicleId)))
        .limit(1);
      const decision = decideVinChange({
        currentVin: current.vin,
        requestedVin: input.vin,
        hasPersonalBmwLink: Boolean(personalLink),
        confirmVinCorrection: options.confirmVinCorrection === true
      });
      if (decision === "locked" || decision === "confirmation_required")
        throw new VinPolicyError(decision);
      // An unchanged decision keeps the stored VIN byte-for-byte (no case or whitespace drift).
      const vin = decision === "unchanged" ? current.vin : input.vin;
      const updated = await tx
        .update(vehicles)
        .set({ ...input, vin, updatedAt: new Date() })
        .where(
          and(
            eq(vehicles.ownerId, ownerId),
            eq(vehicles.id, vehicleId),
            isNull(vehicles.archivedAt)
          )
        )
        .returning();
      if (updated[0]) {
        await tx
          .update(bmwVehicleLinks)
          .set({ enabled: false, updatedAt: new Date() })
          .where(
            and(
              eq(bmwVehicleLinks.ownerId, ownerId),
              eq(bmwVehicleLinks.vehicleId, vehicleId),
              eq(bmwVehicleLinks.providerMode, "personal"),
              input.vin ? sql`${bmwVehicleLinks.externalVin} <> upper(${input.vin})` : sql`true`
            )
          );
        await tx.insert(auditRecords).values({
          ownerId,
          actorUserId: ownerId,
          vehicleId,
          action: "vehicle.updated",
          entityType: "vehicle",
          entityId: vehicleId,
          safeSummary: "Owner updated vehicle identity fields."
        });
        if (decision === "corrected")
          await tx.insert(auditRecords).values({
            ownerId,
            actorUserId: ownerId,
            vehicleId,
            action: "vehicle.vin_corrected",
            entityType: "vehicle",
            entityId: vehicleId,
            safeSummary: "Owner confirmed a VIN correction for the same, unverified vehicle."
          });
      }
      return updated;
    });
    return vehicle ?? null;
  }

  async archive(ownerId: string, vehicleId: string, now = new Date()): Promise<boolean> {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${ownerId}, 0))`);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${ownerId}:${vehicleId}:identity`}, 0))`
      );
      const archived = await tx
        .update(vehicles)
        .set({ archivedAt: now, updatedAt: now })
        .where(
          and(
            eq(vehicles.ownerId, ownerId),
            eq(vehicles.id, vehicleId),
            isNull(vehicles.archivedAt)
          )
        )
        .returning({ id: vehicles.id });
      if (!archived[0]) return archived;
      await tx
        .update(bmwVehicleLinks)
        .set({ enabled: false, updatedAt: now })
        .where(and(eq(bmwVehicleLinks.ownerId, ownerId), eq(bmwVehicleLinks.vehicleId, vehicleId)));
      const removedSelection = await tx
        .delete(selectedVehiclePreferences)
        .where(
          and(
            eq(selectedVehiclePreferences.ownerId, ownerId),
            eq(selectedVehiclePreferences.vehicleId, vehicleId)
          )
        )
        .returning({ vehicleId: selectedVehiclePreferences.vehicleId });
      if (removedSelection[0]) {
        const [replacement] = await tx
          .select({ id: vehicles.id })
          .from(vehicles)
          .where(and(eq(vehicles.ownerId, ownerId), isNull(vehicles.archivedAt)))
          .orderBy(asc(vehicles.createdAt), asc(vehicles.id))
          .limit(1);
        if (replacement) {
          await tx
            .insert(selectedVehiclePreferences)
            .values({ ownerId, vehicleId: replacement.id })
            .onConflictDoUpdate({
              target: selectedVehiclePreferences.ownerId,
              set: { vehicleId: replacement.id, updatedAt: now }
            });
        }
      }
      await tx.insert(auditRecords).values({
        ownerId,
        actorUserId: ownerId,
        vehicleId,
        action: "vehicle.archived",
        entityType: "vehicle",
        entityId: vehicleId,
        safeSummary: "Owner archived a vehicle."
      });
      return archived;
    });
    return Boolean(row);
  }

  /**
   * Brings an archived vehicle back (M12h, ADR-032) with everything recorded for it. Its BMW links
   * stay disabled: BMW data needs a new sign-in. It becomes the selected vehicle only when no other
   * one is selected.
   */
  async restore(ownerId: string, vehicleId: string, now = new Date()): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${ownerId}, 0))`);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${ownerId}:${vehicleId}:identity`}, 0))`
      );
      const [restored] = await tx
        .update(vehicles)
        .set({ archivedAt: null, updatedAt: now })
        .where(
          and(
            eq(vehicles.ownerId, ownerId),
            eq(vehicles.id, vehicleId),
            isNotNull(vehicles.archivedAt)
          )
        )
        .returning({ id: vehicles.id });
      if (!restored) return false;
      await tx
        .insert(selectedVehiclePreferences)
        .values({ ownerId, vehicleId })
        .onConflictDoNothing({ target: selectedVehiclePreferences.ownerId });
      await tx.insert(auditRecords).values({
        ownerId,
        actorUserId: ownerId,
        vehicleId,
        action: "vehicle.restored",
        entityType: "vehicle",
        entityId: vehicleId,
        safeSummary: "Owner restored an archived vehicle."
      });
      return true;
    });
  }

  async select(ownerId: string, vehicleId: string): Promise<boolean> {
    const result = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${ownerId}, 0))`);
      const [owned] = await tx
        .select({ id: vehicles.id })
        .from(vehicles)
        .where(
          and(
            eq(vehicles.ownerId, ownerId),
            eq(vehicles.id, vehicleId),
            isNull(vehicles.archivedAt)
          )
        )
        .limit(1);
      if (!owned) return false;
      await tx
        .insert(selectedVehiclePreferences)
        .values({ ownerId, vehicleId })
        .onConflictDoUpdate({
          target: selectedVehiclePreferences.ownerId,
          set: { vehicleId, updatedAt: new Date() }
        });
      return true;
    });
    return result;
  }

  async selected(ownerId: string) {
    const [row] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .select({ vehicle: vehicles })
        .from(selectedVehiclePreferences)
        .innerJoin(
          vehicles,
          and(
            eq(selectedVehiclePreferences.ownerId, vehicles.ownerId),
            eq(selectedVehiclePreferences.vehicleId, vehicles.id),
            isNull(vehicles.archivedAt)
          )
        )
        .where(eq(selectedVehiclePreferences.ownerId, ownerId))
        .limit(1);
    });
    return row?.vehicle ?? null;
  }
}

type OdometerScope = { ownerId: string; vehicleId: string };

/** One writer at a time decides on a vehicle's readings. */
export async function lockOdometer(tx: MBoardTransaction, scope: OdometerScope): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${scope.ownerId}:${scope.vehicleId}:odometer`}, 0))`
  );
}

/** The accepted readings around a moment; the owner context must be set. */
export async function acceptedNeighbours(
  tx: MBoardTransaction,
  { ownerId, vehicleId, measuredAt }: OdometerScope & { measuredAt: Date }
): Promise<OdometerNeighbours> {
  const nearest = async (where: SQL, order: SQL) => {
    const [row] = await tx
      .select({ km: odometerReadings.km, measuredAt: odometerReadings.measuredAt })
      .from(odometerReadings)
      .where(
        and(
          eq(odometerReadings.ownerId, ownerId),
          eq(odometerReadings.vehicleId, vehicleId),
          eq(odometerReadings.reviewStatus, "accepted"),
          where
        )
      )
      .orderBy(order)
      .limit(1);
    return row ?? null;
  };
  return {
    before: await nearest(
      lt(odometerReadings.measuredAt, measuredAt),
      desc(odometerReadings.measuredAt)
    ),
    same: await nearest(
      eq(odometerReadings.measuredAt, measuredAt),
      asc(odometerReadings.createdAt)
    ),
    after: await nearest(
      gt(odometerReadings.measuredAt, measuredAt),
      asc(odometerReadings.measuredAt)
    )
  };
}

/**
 * Saves a manual reading, or finds the same one saved already (ADR-032). A reading that conflicts
 * with the accepted ones is set aside; one far above the last throws `OdometerJumpError` unless it
 * is confirmed. The caller has set the owner context and holds the odometer lock and then a share
 * lock on the active vehicle.
 *
 * The lock order of every path that writes readings (M12i, ADR-033): the request's idempotency
 * key, the odometer lock, the vehicle row FOR SHARE. Never FOR UPDATE: the worker holds the key
 * share lock of its telemetry rows when it asks for the odometer lock, and a refuel share-locks
 * the vehicle, so a stronger lock here would deadlock with either.
 */
export async function recordManualReading(
  tx: MBoardTransaction,
  input: OdometerScope & { km: number; measuredAt: Date; confirmJump?: boolean }
) {
  const [duplicate] = await tx
    .select()
    .from(odometerReadings)
    .where(
      and(
        eq(odometerReadings.ownerId, input.ownerId),
        eq(odometerReadings.vehicleId, input.vehicleId),
        eq(odometerReadings.provenance, "manual"),
        eq(odometerReadings.measuredAt, input.measuredAt),
        eq(odometerReadings.km, input.km)
      )
    )
    .limit(1);
  if (duplicate) return { reading: duplicate, created: false };

  const neighbours = await acceptedNeighbours(tx, input);
  const inconsistent = !fitsChronology(input.km, neighbours);
  // Asked before anything is written (M12h). A reading that will be set aside anyway isn't.
  const jump = inconsistent ? null : odometerJump(input, neighbours);
  if (jump && !input.confirmJump) throw new OdometerJumpError(jump);
  const [reading] = await tx
    .insert(odometerReadings)
    .values({
      ownerId: input.ownerId,
      vehicleId: input.vehicleId,
      km: input.km,
      measuredAt: input.measuredAt,
      provenance: "manual",
      reviewStatus: inconsistent ? "needs_review" : "accepted",
      createdByUserId: input.ownerId
    })
    .returning();
  if (!reading) throw new Error("Odometer insert did not return a row.");
  await tx.insert(auditRecords).values({
    ownerId: input.ownerId,
    actorUserId: input.ownerId,
    vehicleId: input.vehicleId,
    action: "odometer.created",
    entityType: "odometer_reading",
    entityId: reading.id,
    safeSummary: inconsistent
      ? "Manual reading recorded for chronological review."
      : "Manual reading recorded."
  });
  return { reading, created: true };
}

export class OdometerRepository {
  constructor(private readonly db: MBoardDatabase) {}

  async addManual(input: {
    ownerId: string;
    vehicleId: string;
    km: number;
    measuredAt: Date;
    confirmJump?: boolean;
    now?: Date;
  }) {
    const now = input.now ?? new Date();
    if (input.measuredAt.getTime() > now.getTime() + MAX_MANUAL_ODOMETER_FUTURE_SKEW_MS) {
      throw new RangeError("Odometer measurement time is too far in the future.");
    }
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      await lockOdometer(tx, input);
      const [owned] = await tx
        .select({ id: vehicles.id })
        .from(vehicles)
        .where(
          and(
            eq(vehicles.ownerId, input.ownerId),
            eq(vehicles.id, input.vehicleId),
            isNull(vehicles.archivedAt)
          )
        )
        .for("share")
        .limit(1);
      if (!owned) return null;
      return recordManualReading(tx, input);
    });
  }

  /**
   * Marks a reading as wrong or restores it, and checks the set-aside readings again in the same
   * transaction (M12h, ADR-032). The reading itself never changes and is never deleted. A restored
   * reading is accepted when it fits the accepted ones, and set aside for review otherwise.
   */
  async review(input: {
    ownerId: string;
    vehicleId: string;
    readingId: string;
    action: "reject" | "restore";
    now?: Date;
  }): Promise<OdometerReviewResult | null> {
    const now = input.now ?? new Date();
    const reject = input.action === "reject";
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${input.ownerId}, true)`);
      await lockOdometer(tx, input);
      const [vehicle] = await tx
        .select({ id: vehicles.id })
        .from(vehicles)
        .where(
          and(
            eq(vehicles.ownerId, input.ownerId),
            eq(vehicles.id, input.vehicleId),
            isNull(vehicles.archivedAt)
          )
        )
        .for("share")
        .limit(1);
      if (!vehicle) return null;
      const ofVehicle = and(
        eq(odometerReadings.ownerId, input.ownerId),
        eq(odometerReadings.vehicleId, input.vehicleId)
      );
      const [current] = await tx
        .select()
        .from(odometerReadings)
        .where(and(ofVehicle, eq(odometerReadings.id, input.readingId)))
        .limit(1);
      if (!current) return null;
      // Done already, for example in another tab.
      if ((current.reviewStatus === "rejected") === reject)
        return { reading: current, acceptedCount: 0 };

      const neighbours = await acceptedNeighbours(tx, {
        ...input,
        measuredAt: current.measuredAt
      });
      const [reading] = await tx
        .update(odometerReadings)
        .set(
          reject
            ? { reviewStatus: "rejected", rejectedAt: now, rejectedByUserId: input.ownerId }
            : {
                reviewStatus: fitsChronology(current.km, neighbours) ? "accepted" : "needs_review",
                rejectedAt: null,
                rejectedByUserId: null
              }
        )
        .where(and(ofVehicle, eq(odometerReadings.id, input.readingId)))
        .returning();
      if (!reading) throw new Error("The odometer review did not return a row.");

      const others = await tx
        .select()
        .from(odometerReadings)
        .where(
          and(
            ofVehicle,
            ne(odometerReadings.reviewStatus, "rejected"),
            ne(odometerReadings.id, input.readingId)
          )
        )
        .orderBy(asc(odometerReadings.measuredAt), asc(odometerReadings.createdAt));
      const accepted = others.filter(({ reviewStatus }) => reviewStatus === "accepted");
      if (reading.reviewStatus === "accepted") accepted.push(reading);
      const fitting = acceptableAfterCorrection(
        accepted,
        others.filter(({ reviewStatus }) => reviewStatus === "needs_review")
      );
      if (fitting.length > 0)
        await tx
          .update(odometerReadings)
          .set({ reviewStatus: "accepted" })
          .where(
            and(
              ofVehicle,
              inArray(
                odometerReadings.id,
                fitting.map(({ id }) => id)
              )
            )
          );
      await tx.insert(auditRecords).values({
        ownerId: input.ownerId,
        actorUserId: input.ownerId,
        vehicleId: input.vehicleId,
        action: reject ? "odometer.rejected" : "odometer.restored",
        entityType: "odometer_reading",
        entityId: reading.id,
        safeSummary: `${reject ? "Reading marked as wrong" : "Reading restored"}; ${fitting.length} set-aside readings accepted.`
      });
      return { reading, acceptedCount: fitting.length };
    });
  }

  async history(ownerId: string, vehicleId: string) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .select()
        .from(odometerReadings)
        .where(
          and(eq(odometerReadings.ownerId, ownerId), eq(odometerReadings.vehicleId, vehicleId))
        )
        .orderBy(desc(odometerReadings.measuredAt), desc(odometerReadings.createdAt));
    });
  }

  async latestApplicable(ownerId: string, vehicleId: string) {
    const [reading] = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      return tx
        .select()
        .from(odometerReadings)
        .where(
          and(
            eq(odometerReadings.ownerId, ownerId),
            eq(odometerReadings.vehicleId, vehicleId),
            eq(odometerReadings.reviewStatus, "accepted")
          )
        )
        .orderBy(desc(odometerReadings.measuredAt), desc(odometerReadings.createdAt))
        .limit(1);
    });
    return reading ?? null;
  }
}

export class DevelopmentEmailRepository {
  constructor(private readonly db: MBoardDatabase) {}

  async capture(input: {
    recipient: string;
    purpose: string;
    subject: string;
    actionUrl: string;
    bodyText: string;
  }) {
    await this.db.insert(developmentEmails).values(input);
  }

  async list(recipient?: string) {
    return this.db
      .select()
      .from(developmentEmails)
      .where(recipient ? eq(developmentEmails.recipient, recipient) : undefined)
      .orderBy(desc(developmentEmails.createdAt));
  }
}
