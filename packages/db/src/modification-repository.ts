import { and, asc, count, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type {
  ExpenseRecord,
  ModificationCreateInput,
  ModificationCreated,
  ModificationErrorCode,
  ModificationFields,
  ModificationPoint,
  ModificationRecord,
  ModificationRepositoryPort,
  ModificationResult
} from "@mboard/domain";
import { recordChanged } from "@mboard/domain";

import type { MBoardDatabase } from "./client";
import { toExpenseRecord } from "./maintenance-repository";
import { auditRecords, expenses, modificationAttachments, modifications, vehicles } from "./schema";

type Transaction = Parameters<Parameters<MBoardDatabase["transaction"]>[0]>[0];
type Failure = { ok: false; error: ModificationErrorCode };

class ResultAbort extends Error {
  constructor(readonly result: Failure) {
    super("Modification transaction aborted with a domain result.");
  }
}

function fail(error: ModificationErrorCode): Failure {
  return { ok: false, error };
}

function databaseErrorDetails(error: unknown): { code?: string; constraint?: string } {
  for (let current: unknown = error, depth = 0; current && depth < 4; depth += 1) {
    if (typeof current === "object" && "code" in current && typeof current.code === "string")
      return {
        code: current.code,
        ...("constraint" in current && typeof current.constraint === "string"
          ? { constraint: current.constraint }
          : {})
      };
    current = typeof current === "object" && "cause" in current ? current.cause : undefined;
  }
  return {};
}

async function ownerContext(tx: Transaction, ownerId: string): Promise<void> {
  await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
}

async function advisoryLock(tx: Transaction, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/** Share-locks the owner's active vehicle so a concurrent archive serializes with the write. */
async function lockActiveVehicle(
  tx: Transaction,
  ownerId: string,
  vehicleId: string
): Promise<boolean> {
  const [row] = await tx
    .select({ id: vehicles.id })
    .from(vehicles)
    .where(
      and(eq(vehicles.ownerId, ownerId), eq(vehicles.id, vehicleId), isNull(vehicles.archivedAt))
    )
    .for("share")
    .limit(1);
  return Boolean(row);
}

async function audit(
  tx: Transaction,
  input: { ownerId: string; vehicleId: string; action: string; entityId: string; summary: string }
): Promise<void> {
  // Safe summaries only: categories and states, never the name, brand, link, notes or fields.
  await tx.insert(auditRecords).values({
    ownerId: input.ownerId,
    actorUserId: input.ownerId,
    vehicleId: input.vehicleId,
    action: input.action,
    entityType: "modification",
    entityId: input.entityId,
    safeSummary: input.summary
  });
}

type ModificationRow = typeof modifications.$inferSelect;

function point(
  on: string | null,
  precision: "exact" | "month" | null,
  km: number | null,
  kmPrecision: "exact" | "approximate" | null
): ModificationPoint {
  return { on, precision, km, kmPrecision };
}

function toRecord(row: ModificationRow): ModificationRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    vehicleId: row.vehicleId,
    name: row.name,
    category: row.category,
    brand: row.brand,
    partNumber: row.partNumber,
    url: row.url,
    notes: row.notes,
    status: row.status,
    fittedBeforeOwnership: row.fittedBeforeOwnership,
    installed: point(
      row.installedOn,
      row.installedOnPrecision,
      row.installedKm,
      row.installedKmPrecision
    ),
    removed: point(row.removedOn, row.removedOnPrecision, row.removedKm, row.removedKmPrecision),
    originalPartKept: row.originalPartKept,
    customFields: Array.isArray(row.customFields)
      ? row.customFields.map((field) => ({ label: field.label, value: field.value }))
      : [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

function values(input: ModificationFields) {
  return {
    name: input.name,
    category: input.category,
    brand: input.brand,
    partNumber: input.partNumber,
    url: input.url,
    notes: input.notes,
    status: input.status,
    fittedBeforeOwnership: input.fittedBeforeOwnership,
    installedOn: input.installed.on,
    installedOnPrecision: input.installed.precision,
    installedKm: input.installed.km,
    installedKmPrecision: input.installed.kmPrecision,
    removedOn: input.removed.on,
    removedOnPrecision: input.removed.precision,
    removedKm: input.removed.km,
    removedKmPrecision: input.removed.kmPrecision,
    originalPartKept: input.originalPartKept,
    customFields: input.customFields.map((field) => ({ label: field.label, value: field.value }))
  };
}

/** Safe audit wording: the category and the states only. */
function summaryOf(input: ModificationFields): string {
  return [
    `category ${input.category.replaceAll("_", " ")}`,
    input.status,
    input.fittedBeforeOwnership ? "fitted before ownership" : null,
    input.customFields.length > 0 ? `${input.customFields.length} custom fields` : null
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * Owner-scoped modification persistence. Each method runs in one transaction with the
 * transaction-local RLS owner context and explicit owner/vehicle predicates, so a guessed or
 * foreign identifier behaves exactly like a nonexistent one.
 */
export class ModificationRepository implements ModificationRepositoryPort {
  constructor(private readonly db: MBoardDatabase) {}

  private async inTransaction<T>(
    ownerId: string,
    work: (tx: Transaction) => Promise<ModificationResult<T>>
  ): Promise<ModificationResult<T>> {
    try {
      return await this.db.transaction(async (tx) => {
        await ownerContext(tx, ownerId);
        const result = await work(tx);
        // Abort (roll back) on a domain failure so no partial write survives.
        if (!result.ok) throw new ResultAbort(result);
        return result;
      });
    } catch (error) {
      if (error instanceof ResultAbort) return error.result;
      const details = databaseErrorDetails(error);
      if (
        details.code === "23505" &&
        details.constraint === "modifications_owner_idempotency_unique"
      )
        return fail("idempotency_conflict");
      // RESTRICT backstops: an expense or attachment linked meanwhile keeps the record.
      if (
        (details.code === "23001" || details.code === "23503") &&
        (details.constraint === "expenses_owner_modification_fk" ||
          details.constraint === "modification_attachments_modification_fk")
      )
        return fail("modification_in_use");
      throw error;
    }
  }

  private async read<T>(ownerId: string, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      return work(tx);
    });
  }

  list(ownerId: string, vehicleId: string): Promise<ModificationRecord[]> {
    return this.read(ownerId, async (tx) => {
      const rows = await tx
        .select()
        .from(modifications)
        .where(and(eq(modifications.ownerId, ownerId), eq(modifications.vehicleId, vehicleId)))
        .orderBy(asc(modifications.createdAt), asc(modifications.id));
      return rows.map(toRecord);
    });
  }

  listLinkedExpenses(ownerId: string, vehicleId: string): Promise<ExpenseRecord[]> {
    return this.read(ownerId, async (tx) => {
      const rows = await tx
        .select()
        .from(expenses)
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.vehicleId, vehicleId),
            isNotNull(expenses.modificationId)
          )
        )
        .orderBy(desc(expenses.occurredOn), desc(expenses.createdAt));
      return rows.map(toExpenseRecord);
    });
  }

  attachmentCounts(ownerId: string, vehicleId: string): Promise<Record<string, number>> {
    return this.read(ownerId, async (tx) => {
      const rows = await tx
        .select({ modificationId: modificationAttachments.modificationId, files: count() })
        .from(modificationAttachments)
        .where(
          and(
            eq(modificationAttachments.ownerId, ownerId),
            eq(modificationAttachments.vehicleId, vehicleId)
          )
        )
        .groupBy(modificationAttachments.modificationId);
      return Object.fromEntries(rows.map((row) => [row.modificationId, Number(row.files)]));
    });
  }

  async create(
    ownerId: string,
    vehicleId: string,
    input: ModificationCreateInput
  ): Promise<ModificationResult<ModificationCreated>> {
    return this.inTransaction<ModificationCreated>(ownerId, async (tx) => {
      await advisoryLock(tx, `${ownerId}:idempotency:${input.idempotencyKey}`);
      const [replay] = await tx
        .select()
        .from(modifications)
        .where(
          and(
            eq(modifications.ownerId, ownerId),
            eq(modifications.idempotencyKey, input.idempotencyKey)
          )
        )
        .limit(1);
      if (replay)
        return replay.vehicleId === vehicleId
          ? { ok: true, value: { record: toRecord(replay), created: false } }
          : fail("idempotency_conflict");
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId))) return fail("not_found");
      const [row] = await tx
        .insert(modifications)
        .values({ ownerId, vehicleId, ...values(input), idempotencyKey: input.idempotencyKey })
        .returning();
      if (!row) throw new Error("Modification insert did not return a row.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "modification.created",
        entityId: row.id,
        summary: `Owner added a modification (${summaryOf(input)}).`
      });
      return { ok: true, value: { record: toRecord(row), created: true } };
    });
  }

  async update(
    ownerId: string,
    vehicleId: string,
    modificationId: string,
    input: ModificationFields,
    expectedUpdatedAt?: Date
  ): Promise<ModificationResult<ModificationRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId))) return fail("not_found");
      const [existing] = await tx
        .select({ status: modifications.status, updatedAt: modifications.updatedAt })
        .from(modifications)
        .where(
          and(
            eq(modifications.ownerId, ownerId),
            eq(modifications.vehicleId, vehicleId),
            eq(modifications.id, modificationId)
          )
        )
        .for("update")
        .limit(1);
      if (!existing) return fail("not_found");
      if (recordChanged(existing, expectedUpdatedAt)) return fail("record_changed");
      const [row] = await tx
        .update(modifications)
        .set({ ...values(input), updatedAt: new Date() })
        .where(
          and(
            eq(modifications.ownerId, ownerId),
            eq(modifications.vehicleId, vehicleId),
            eq(modifications.id, modificationId)
          )
        )
        .returning();
      if (!row) throw new Error("Modification update did not return a row.");
      const change =
        existing.status !== input.status
          ? input.status === "removed"
            ? "marked as removed"
            : "marked as installed again"
          : "edited";
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "modification.updated",
        entityId: modificationId,
        summary: `Owner ${change} a modification (${summaryOf(input)}).`
      });
      return { ok: true, value: toRecord(row) };
    });
  }

  async delete(
    ownerId: string,
    vehicleId: string,
    modificationId: string
  ): Promise<ModificationResult<true>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId))) return fail("not_found");
      // Lock the row so a concurrent expense link or attachment waits for this decision.
      const [existing] = await tx
        .select({ id: modifications.id })
        .from(modifications)
        .where(
          and(
            eq(modifications.ownerId, ownerId),
            eq(modifications.vehicleId, vehicleId),
            eq(modifications.id, modificationId)
          )
        )
        .for("update")
        .limit(1);
      if (!existing) return fail("not_found");
      const [expense] = await tx
        .select({ id: expenses.id })
        .from(expenses)
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.vehicleId, vehicleId),
            eq(expenses.modificationId, modificationId)
          )
        )
        .limit(1);
      const [file] = await tx
        .select({ id: modificationAttachments.attachmentId })
        .from(modificationAttachments)
        .where(
          and(
            eq(modificationAttachments.ownerId, ownerId),
            eq(modificationAttachments.vehicleId, vehicleId),
            eq(modificationAttachments.modificationId, modificationId)
          )
        )
        .limit(1);
      if (expense || file) return fail("modification_in_use");
      await tx
        .delete(modifications)
        .where(
          and(
            eq(modifications.ownerId, ownerId),
            eq(modifications.vehicleId, vehicleId),
            eq(modifications.id, modificationId)
          )
        );
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "modification.deleted",
        entityId: modificationId,
        summary: "Owner deleted a modification without linked expenses or files."
      });
      return { ok: true, value: true };
    });
  }
}
