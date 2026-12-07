import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  quotaDecision,
  type AttachmentErrorCode,
  type AttachmentLink,
  type AttachmentLinkKind,
  type AttachmentRecord,
  type AttachmentRepositoryPort,
  type AttachmentResult,
  type AttachmentTarget,
  type AttachmentTargetKind,
  type NewAttachment,
  type StoredMediaType,
  type UnlinkOutcome
} from "@mboard/domain";

import type { MBoardDatabase } from "./client";
import {
  actionItemAttachments,
  actionItems,
  attachments,
  auditRecords,
  expenseAttachments,
  expenses,
  factoryAttachments,
  modificationAttachments,
  modifications,
  refuels,
  serviceEventAttachments,
  serviceEvents,
  tireSetAttachments,
  tireSets,
  vehicles
} from "./schema";

type Transaction = Parameters<Parameters<MBoardDatabase["transaction"]>[0]>[0];

class ResultAbort<T> extends Error {
  constructor(readonly result: AttachmentResult<T>) {
    super("Attachment transaction aborted with a domain result.");
  }
}

async function ownerContext(tx: Transaction, ownerId: string): Promise<void> {
  await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
}

async function advisoryLock(tx: Transaction, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/**
 * Serializes every attachment mutation of one owner (upload and quota reservation, link, unlink
 * and record-deletion detach). Attachment rows are immutable and the web role has no UPDATE
 * privilege, so this transaction-scoped advisory lock replaces row locks. Callers always lock
 * the affected record first, then this lock, so record deletes and links never deadlock.
 */
export async function lockOwnerAttachments(tx: Transaction, ownerId: string): Promise<void> {
  await advisoryLock(tx, `${ownerId}:attachments`);
}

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

const TARGET_LABEL: Record<AttachmentLinkKind, string> = {
  service_event: "service event",
  expense: "expense",
  action_item: "action item",
  tire_set: "tire set",
  modification: "modification",
  factory_specification: "factory specification",
  vehicle_image: "factory specification image"
};

async function audit(
  tx: Transaction,
  input: { ownerId: string; vehicleId: string; action: string; entityId: string; summary: string }
): Promise<void> {
  // Safe summaries only: never a filename, storage key or file content.
  await tx.insert(auditRecords).values({
    ownerId: input.ownerId,
    actorUserId: input.ownerId,
    vehicleId: input.vehicleId,
    action: input.action,
    entityType: "attachment",
    entityId: input.entityId,
    safeSummary: input.summary
  });
}

function fileNoun(kind: string): string {
  return kind === "document" ? "a PDF document" : "an image";
}

/** Checks (and share-locks) that the record exists for this owner and vehicle. */
async function lockTarget(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  target: AttachmentTarget
): Promise<boolean> {
  switch (target.kind) {
    case "service_event": {
      const [row] = await tx
        .select({ id: serviceEvents.id })
        .from(serviceEvents)
        .where(
          and(
            eq(serviceEvents.ownerId, ownerId),
            eq(serviceEvents.vehicleId, vehicleId),
            eq(serviceEvents.id, target.id)
          )
        )
        .for("share")
        .limit(1);
      return Boolean(row);
    }
    case "expense": {
      const [row] = await tx
        .select({ id: expenses.id })
        .from(expenses)
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.vehicleId, vehicleId),
            eq(expenses.id, target.id),
            // M7: a refuel's own expense takes no attachments (receipts are out of scope).
            sql`not exists (select 1 from ${refuels} where ${refuels.ownerId} = ${expenses.ownerId} and ${refuels.expenseId} = ${expenses.id})`
          )
        )
        .for("share")
        .limit(1);
      return Boolean(row);
    }
    case "action_item": {
      const [row] = await tx
        .select({ id: actionItems.id })
        .from(actionItems)
        .where(
          and(
            eq(actionItems.ownerId, ownerId),
            eq(actionItems.vehicleId, vehicleId),
            eq(actionItems.id, target.id)
          )
        )
        .for("share")
        .limit(1);
      return Boolean(row);
    }
    case "tire_set": {
      const [row] = await tx
        .select({ id: tireSets.id })
        .from(tireSets)
        .where(
          and(
            eq(tireSets.ownerId, ownerId),
            eq(tireSets.vehicleId, vehicleId),
            eq(tireSets.id, target.id)
          )
        )
        .for("share")
        .limit(1);
      return Boolean(row);
    }
    case "factory_specification": {
      // M10a: the target is the vehicle itself (its factory specification).
      if (target.id !== vehicleId) return false;
      const [row] = await tx
        .select({ id: vehicles.id })
        .from(vehicles)
        .where(and(eq(vehicles.ownerId, ownerId), eq(vehicles.id, vehicleId)))
        .for("share")
        .limit(1);
      return Boolean(row);
    }
    case "modification": {
      const [row] = await tx
        .select({ id: modifications.id })
        .from(modifications)
        .where(
          and(
            eq(modifications.ownerId, ownerId),
            eq(modifications.vehicleId, vehicleId),
            eq(modifications.id, target.id)
          )
        )
        .for("share")
        .limit(1);
      return Boolean(row);
    }
  }
}

async function insertLink(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  attachmentId: string,
  target: AttachmentTarget
): Promise<boolean> {
  const common = { ownerId, vehicleId, attachmentId };
  switch (target.kind) {
    case "service_event":
      return (
        (
          await tx
            .insert(serviceEventAttachments)
            .values({ ...common, serviceEventId: target.id })
            .onConflictDoNothing()
            .returning({ id: serviceEventAttachments.attachmentId })
        ).length > 0
      );
    case "expense":
      return (
        (
          await tx
            .insert(expenseAttachments)
            .values({ ...common, expenseId: target.id })
            .onConflictDoNothing()
            .returning({ id: expenseAttachments.attachmentId })
        ).length > 0
      );
    case "action_item":
      return (
        (
          await tx
            .insert(actionItemAttachments)
            .values({ ...common, actionItemId: target.id })
            .onConflictDoNothing()
            .returning({ id: actionItemAttachments.attachmentId })
        ).length > 0
      );
    case "tire_set":
      return (
        (
          await tx
            .insert(tireSetAttachments)
            .values({ ...common, tireSetId: target.id })
            .onConflictDoNothing()
            .returning({ id: tireSetAttachments.attachmentId })
        ).length > 0
      );
    case "modification":
      return (
        (
          await tx
            .insert(modificationAttachments)
            .values({ ...common, modificationId: target.id })
            .onConflictDoNothing()
            .returning({ id: modificationAttachments.attachmentId })
        ).length > 0
      );
    case "factory_specification":
      // One row per file and vehicle: a file that is already the vehicle image is not also
      // linked as a document (the conflict leaves it unchanged).
      if (target.id !== vehicleId) return false;
      return (
        (
          await tx
            .insert(factoryAttachments)
            .values({ ...common, role: "document" })
            .onConflictDoNothing()
            .returning({ id: factoryAttachments.attachmentId })
        ).length > 0
      );
  }
}

/** Removes the links of the given records (optionally of one attachment) and returns their count. */
async function deleteLinks(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  kind: AttachmentLinkKind,
  targetIds: readonly string[],
  attachmentId: string | null
): Promise<string[]> {
  if (targetIds.length === 0) return [];
  switch (kind) {
    case "service_event":
      return (
        await tx
          .delete(serviceEventAttachments)
          .where(
            and(
              eq(serviceEventAttachments.ownerId, ownerId),
              eq(serviceEventAttachments.vehicleId, vehicleId),
              inArray(serviceEventAttachments.serviceEventId, [...targetIds]),
              attachmentId ? eq(serviceEventAttachments.attachmentId, attachmentId) : undefined
            )
          )
          .returning({ attachmentId: serviceEventAttachments.attachmentId })
      ).map((row) => row.attachmentId);
    case "expense":
      return (
        await tx
          .delete(expenseAttachments)
          .where(
            and(
              eq(expenseAttachments.ownerId, ownerId),
              eq(expenseAttachments.vehicleId, vehicleId),
              inArray(expenseAttachments.expenseId, [...targetIds]),
              attachmentId ? eq(expenseAttachments.attachmentId, attachmentId) : undefined
            )
          )
          .returning({ attachmentId: expenseAttachments.attachmentId })
      ).map((row) => row.attachmentId);
    case "action_item":
      return (
        await tx
          .delete(actionItemAttachments)
          .where(
            and(
              eq(actionItemAttachments.ownerId, ownerId),
              eq(actionItemAttachments.vehicleId, vehicleId),
              inArray(actionItemAttachments.actionItemId, [...targetIds]),
              attachmentId ? eq(actionItemAttachments.attachmentId, attachmentId) : undefined
            )
          )
          .returning({ attachmentId: actionItemAttachments.attachmentId })
      ).map((row) => row.attachmentId);
    case "tire_set":
      return (
        await tx
          .delete(tireSetAttachments)
          .where(
            and(
              eq(tireSetAttachments.ownerId, ownerId),
              eq(tireSetAttachments.vehicleId, vehicleId),
              inArray(tireSetAttachments.tireSetId, [...targetIds]),
              attachmentId ? eq(tireSetAttachments.attachmentId, attachmentId) : undefined
            )
          )
          .returning({ attachmentId: tireSetAttachments.attachmentId })
      ).map((row) => row.attachmentId);
    case "modification":
      return (
        await tx
          .delete(modificationAttachments)
          .where(
            and(
              eq(modificationAttachments.ownerId, ownerId),
              eq(modificationAttachments.vehicleId, vehicleId),
              inArray(modificationAttachments.modificationId, [...targetIds]),
              attachmentId ? eq(modificationAttachments.attachmentId, attachmentId) : undefined
            )
          )
          .returning({ attachmentId: modificationAttachments.attachmentId })
      ).map((row) => row.attachmentId);
    case "factory_specification":
    case "vehicle_image":
      // The factory specification's target ID is the vehicle ID.
      if (!targetIds.includes(vehicleId)) return [];
      return (
        await tx
          .delete(factoryAttachments)
          .where(
            and(
              eq(factoryAttachments.ownerId, ownerId),
              eq(factoryAttachments.vehicleId, vehicleId),
              eq(factoryAttachments.role, kind === "vehicle_image" ? "vehicle_image" : "document"),
              attachmentId ? eq(factoryAttachments.attachmentId, attachmentId) : undefined
            )
          )
          .returning({ attachmentId: factoryAttachments.attachmentId })
      ).map((row) => row.attachmentId);
  }
}

/** Every link of the given attachments (or of all the vehicle's attachments). */
export async function linksOf(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  attachmentIds: readonly string[] | null
): Promise<Map<string, AttachmentLink[]>> {
  const links = new Map<string, AttachmentLink[]>();
  if (attachmentIds !== null && attachmentIds.length === 0) return links;
  const add = (attachmentId: string, target: AttachmentLink) =>
    links.set(attachmentId, [...(links.get(attachmentId) ?? []), target]);
  const ids = attachmentIds === null ? null : [...attachmentIds];
  // Sequential: one transaction client runs one query at a time.
  const events = await tx
    .select({
      attachmentId: serviceEventAttachments.attachmentId,
      id: serviceEventAttachments.serviceEventId
    })
    .from(serviceEventAttachments)
    .where(
      and(
        eq(serviceEventAttachments.ownerId, ownerId),
        eq(serviceEventAttachments.vehicleId, vehicleId),
        ids ? inArray(serviceEventAttachments.attachmentId, ids) : undefined
      )
    )
    .orderBy(asc(serviceEventAttachments.createdAt));
  const expenseRows = await tx
    .select({ attachmentId: expenseAttachments.attachmentId, id: expenseAttachments.expenseId })
    .from(expenseAttachments)
    .where(
      and(
        eq(expenseAttachments.ownerId, ownerId),
        eq(expenseAttachments.vehicleId, vehicleId),
        ids ? inArray(expenseAttachments.attachmentId, ids) : undefined
      )
    )
    .orderBy(asc(expenseAttachments.createdAt));
  const items = await tx
    .select({
      attachmentId: actionItemAttachments.attachmentId,
      id: actionItemAttachments.actionItemId
    })
    .from(actionItemAttachments)
    .where(
      and(
        eq(actionItemAttachments.ownerId, ownerId),
        eq(actionItemAttachments.vehicleId, vehicleId),
        ids ? inArray(actionItemAttachments.attachmentId, ids) : undefined
      )
    )
    .orderBy(asc(actionItemAttachments.createdAt));
  const tireRows = await tx
    .select({ attachmentId: tireSetAttachments.attachmentId, id: tireSetAttachments.tireSetId })
    .from(tireSetAttachments)
    .where(
      and(
        eq(tireSetAttachments.ownerId, ownerId),
        eq(tireSetAttachments.vehicleId, vehicleId),
        ids ? inArray(tireSetAttachments.attachmentId, ids) : undefined
      )
    )
    .orderBy(asc(tireSetAttachments.createdAt));
  const modificationRows = await tx
    .select({
      attachmentId: modificationAttachments.attachmentId,
      id: modificationAttachments.modificationId
    })
    .from(modificationAttachments)
    .where(
      and(
        eq(modificationAttachments.ownerId, ownerId),
        eq(modificationAttachments.vehicleId, vehicleId),
        ids ? inArray(modificationAttachments.attachmentId, ids) : undefined
      )
    )
    .orderBy(asc(modificationAttachments.createdAt));
  const factoryRows = await tx
    .select({ attachmentId: factoryAttachments.attachmentId, role: factoryAttachments.role })
    .from(factoryAttachments)
    .where(
      and(
        eq(factoryAttachments.ownerId, ownerId),
        eq(factoryAttachments.vehicleId, vehicleId),
        ids ? inArray(factoryAttachments.attachmentId, ids) : undefined
      )
    )
    .orderBy(asc(factoryAttachments.createdAt));
  for (const row of events) add(row.attachmentId, { kind: "service_event", id: row.id });
  for (const row of expenseRows) add(row.attachmentId, { kind: "expense", id: row.id });
  for (const row of items) add(row.attachmentId, { kind: "action_item", id: row.id });
  for (const row of tireRows) add(row.attachmentId, { kind: "tire_set", id: row.id });
  for (const row of modificationRows) add(row.attachmentId, { kind: "modification", id: row.id });
  for (const row of factoryRows)
    add(row.attachmentId, {
      kind: row.role === "vehicle_image" ? "vehicle_image" : "factory_specification",
      id: vehicleId
    });
  return links;
}

type AttachmentRow = typeof attachments.$inferSelect;

export function toAttachmentRecord(row: AttachmentRow, links: AttachmentLink[]): AttachmentRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    vehicleId: row.vehicleId,
    storageKey: row.storageKey,
    displayName: row.displayName,
    mediaType: row.mediaType as StoredMediaType,
    kind: row.kind === "document" ? "document" : "image",
    byteSize: row.byteSize,
    sha256: row.sha256,
    createdAt: row.createdAt,
    links
  };
}

/** Reads the given attachments under the owner's attachment lock (taken by the caller). */
async function attachmentRows(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  ids: readonly string[]
): Promise<AttachmentRow[]> {
  if (ids.length === 0) return [];
  return tx
    .select()
    .from(attachments)
    .where(
      and(
        eq(attachments.ownerId, ownerId),
        eq(attachments.vehicleId, vehicleId),
        inArray(attachments.id, [...ids])
      )
    )
    .orderBy(asc(attachments.id));
}

async function deleteAttachmentRows(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  ids: readonly string[]
): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .delete(attachments)
    .where(
      and(
        eq(attachments.ownerId, ownerId),
        eq(attachments.vehicleId, vehicleId),
        inArray(attachments.id, [...ids])
      )
    );
}

export type DetachResult =
  { ok: true; removedLinks: number; removedStorageKeys: string[] } | { ok: false };

/**
 * Inside a record-deletion transaction (the records are already locked): removes every
 * attachment link of the given records and deletes the attachment rows left without any link.
 * Deleting files requires `confirmFileDeletion`; otherwise `{ ok: false }` and the caller rolls
 * back. Returns the storage keys to remove after the commit.
 */
export async function detachRecordsInTransaction(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  targets: readonly AttachmentTarget[],
  confirmFileDeletion: boolean
): Promise<DetachResult> {
  const idsOf = (kind: AttachmentTargetKind) =>
    targets.filter((target) => target.kind === kind).map((target) => target.id);
  // Take the owner's attachment lock before reading links, so a concurrent "attach existing"
  // or unlink either commits first (and is seen) or waits until this delete has committed.
  await lockOwnerAttachments(tx, ownerId);
  const affected = await linksOfTargets(tx, ownerId, vehicleId, targets);
  if (affected.length === 0) return { ok: true, removedLinks: 0, removedStorageKeys: [] };
  const locked = await attachmentRows(tx, ownerId, vehicleId, affected);
  let removedLinks = 0;
  for (const kind of [
    "service_event",
    "expense",
    "action_item",
    "tire_set",
    "modification",
    "factory_specification"
  ] as const)
    removedLinks += (await deleteLinks(tx, ownerId, vehicleId, kind, idsOf(kind), null)).length;
  const remaining = await linksOf(
    tx,
    ownerId,
    vehicleId,
    locked.map((row) => row.id)
  );
  const orphans = locked.filter((row) => !remaining.has(row.id));
  if (orphans.length > 0 && !confirmFileDeletion) return { ok: false };
  await deleteAttachmentRows(
    tx,
    ownerId,
    vehicleId,
    orphans.map((row) => row.id)
  );
  for (const row of orphans)
    await audit(tx, {
      ownerId,
      vehicleId,
      action: "attachment.deleted",
      entityId: row.id,
      summary: `Owner deleted ${fileNoun(row.kind)} together with its last linked record.`
    });
  return { ok: true, removedLinks, removedStorageKeys: orphans.map((row) => row.storageKey) };
}

async function linksOfTargets(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  targets: readonly AttachmentTarget[]
): Promise<string[]> {
  const idsOf = (kind: AttachmentTargetKind) =>
    targets.filter((target) => target.kind === kind).map((target) => target.id);
  const [events, expenseIds, items, tires, mods, factory] = [
    idsOf("service_event"),
    idsOf("expense"),
    idsOf("action_item"),
    idsOf("tire_set"),
    idsOf("modification"),
    idsOf("factory_specification").filter((id) => id === vehicleId)
  ];
  const rows = [
    events.length
      ? await tx
          .select({ id: serviceEventAttachments.attachmentId })
          .from(serviceEventAttachments)
          .where(
            and(
              eq(serviceEventAttachments.ownerId, ownerId),
              eq(serviceEventAttachments.vehicleId, vehicleId),
              inArray(serviceEventAttachments.serviceEventId, events)
            )
          )
      : [],
    expenseIds.length
      ? await tx
          .select({ id: expenseAttachments.attachmentId })
          .from(expenseAttachments)
          .where(
            and(
              eq(expenseAttachments.ownerId, ownerId),
              eq(expenseAttachments.vehicleId, vehicleId),
              inArray(expenseAttachments.expenseId, expenseIds)
            )
          )
      : [],
    items.length
      ? await tx
          .select({ id: actionItemAttachments.attachmentId })
          .from(actionItemAttachments)
          .where(
            and(
              eq(actionItemAttachments.ownerId, ownerId),
              eq(actionItemAttachments.vehicleId, vehicleId),
              inArray(actionItemAttachments.actionItemId, items)
            )
          )
      : [],
    tires.length
      ? await tx
          .select({ id: tireSetAttachments.attachmentId })
          .from(tireSetAttachments)
          .where(
            and(
              eq(tireSetAttachments.ownerId, ownerId),
              eq(tireSetAttachments.vehicleId, vehicleId),
              inArray(tireSetAttachments.tireSetId, tires)
            )
          )
      : [],
    mods.length
      ? await tx
          .select({ id: modificationAttachments.attachmentId })
          .from(modificationAttachments)
          .where(
            and(
              eq(modificationAttachments.ownerId, ownerId),
              eq(modificationAttachments.vehicleId, vehicleId),
              inArray(modificationAttachments.modificationId, mods)
            )
          )
      : [],
    factory.length
      ? await tx
          .select({ id: factoryAttachments.attachmentId })
          .from(factoryAttachments)
          .where(
            and(
              eq(factoryAttachments.ownerId, ownerId),
              eq(factoryAttachments.vehicleId, vehicleId),
              eq(factoryAttachments.role, "document")
            )
          )
      : []
  ];
  return [...new Set(rows.flat().map((row) => row.id))];
}

/** A short suffix for record-deletion audit summaries; empty when nothing was attached. */
export function attachmentAuditSuffix(result: {
  removedLinks: number;
  removedStorageKeys: string[];
}) {
  if (result.removedLinks === 0) return "";
  const links = `${result.removedLinks} attachment link${result.removedLinks === 1 ? "" : "s"}`;
  const files = result.removedStorageKeys.length;
  return ` ${links} removed; ${files} file${files === 1 ? "" : "s"} deleted.`;
}

/**
 * Owner-scoped attachment persistence. Each method runs in one transaction with the
 * transaction-local RLS owner context and explicit owner/vehicle predicates; foreign or guessed
 * identifiers behave exactly like nonexistent ones.
 */
export class AttachmentRepository implements AttachmentRepositoryPort {
  constructor(private readonly db: MBoardDatabase) {}

  private async inTransaction<T>(
    ownerId: string,
    work: (tx: Transaction) => Promise<AttachmentResult<T>>
  ): Promise<AttachmentResult<T>> {
    try {
      return await this.db.transaction(async (tx) => {
        await ownerContext(tx, ownerId);
        const result = await work(tx);
        if (!result.ok) throw new ResultAbort(result);
        return result;
      });
    } catch (error) {
      if (error instanceof ResultAbort) return error.result as AttachmentResult<T>;
      throw error;
    }
  }

  async usage(ownerId: string): Promise<number> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      return usedBytes(tx, ownerId);
    });
  }

  async targetExists(
    ownerId: string,
    vehicleId: string,
    target: AttachmentTarget
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      return lockTarget(tx, ownerId, vehicleId, target);
    });
  }

  async createWithLink(
    ownerId: string,
    vehicleId: string,
    input: NewAttachment,
    target: AttachmentTarget,
    quotaBytes: number
  ): Promise<AttachmentResult<AttachmentRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      if (!(await lockTarget(tx, ownerId, vehicleId, target)))
        return { ok: false, error: "target_not_found" };
      await lockOwnerAttachments(tx, ownerId);
      const decision = quotaDecision(await usedBytes(tx, ownerId), input.byteSize, quotaBytes);
      if (!decision.ok) return { ok: false, error: "quota_exceeded" };
      const [row] = await tx
        .insert(attachments)
        .values({ ownerId, vehicleId, ...input })
        .returning();
      if (!row) throw new Error("Attachment insert did not return a row.");
      await insertLink(tx, ownerId, vehicleId, row.id, target);
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "attachment.uploaded",
        entityId: row.id,
        summary: `Owner uploaded ${fileNoun(row.kind)} to a ${TARGET_LABEL[target.kind]}.`
      });
      return { ok: true, value: toAttachmentRecord(row, [target]) };
    });
  }

  async link(
    ownerId: string,
    vehicleId: string,
    attachmentId: string,
    target: AttachmentTarget
  ): Promise<AttachmentResult<{ record: AttachmentRecord; created: boolean }>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      // Lock order record → owner attachment lock, the same as record deletion.
      if (!(await lockTarget(tx, ownerId, vehicleId, target)))
        return { ok: false, error: "target_not_found" };
      await lockOwnerAttachments(tx, ownerId);
      const [row] = await attachmentRows(tx, ownerId, vehicleId, [attachmentId]);
      if (!row) return { ok: false, error: "not_found" };
      const created = await insertLink(tx, ownerId, vehicleId, row.id, target);
      if (created)
        await audit(tx, {
          ownerId,
          vehicleId,
          action: "attachment.linked",
          entityId: row.id,
          summary: `Owner attached an existing ${row.kind === "document" ? "PDF document" : "image"} to a ${TARGET_LABEL[target.kind]}.`
        });
      const links = await linksOf(tx, ownerId, vehicleId, [row.id]);
      return {
        ok: true,
        value: { record: toAttachmentRecord(row, links.get(row.id) ?? []), created }
      };
    });
  }

  async unlink(
    ownerId: string,
    vehicleId: string,
    attachmentId: string,
    target: AttachmentTarget,
    confirmFileDeletion: boolean
  ): Promise<AttachmentResult<UnlinkOutcome>> {
    return this.inTransaction<UnlinkOutcome>(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId)))
        return { ok: false, error: "not_found" };
      await lockOwnerAttachments(tx, ownerId);
      const [row] = await attachmentRows(tx, ownerId, vehicleId, [attachmentId]);
      if (!row) return { ok: false, error: "not_found" };
      const removed = await deleteLinks(tx, ownerId, vehicleId, target.kind, [target.id], row.id);
      if (removed.length === 0) return { ok: false, error: "not_found" };
      const remaining = await linksOf(tx, ownerId, vehicleId, [row.id]);
      if (remaining.has(row.id)) {
        await audit(tx, {
          ownerId,
          vehicleId,
          action: "attachment.unlinked",
          entityId: row.id,
          summary: `Owner removed ${fileNoun(row.kind)} from a ${TARGET_LABEL[target.kind]}; it stays attached elsewhere.`
        });
        return { ok: true, value: { fileDeleted: false, deletedStorageKey: null } };
      }
      const error: AttachmentErrorCode = "file_deletion_confirmation_required";
      if (!confirmFileDeletion) return { ok: false, error };
      await deleteAttachmentRows(tx, ownerId, vehicleId, [row.id]);
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "attachment.deleted",
        entityId: row.id,
        summary: `Owner removed ${fileNoun(row.kind)} from its last ${TARGET_LABEL[target.kind]} and deleted the file.`
      });
      return { ok: true, value: { fileDeleted: true, deletedStorageKey: row.storageKey } };
    });
  }

  async listVehicle(ownerId: string, vehicleId: string): Promise<AttachmentRecord[]> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const rows = await tx
        .select()
        .from(attachments)
        .where(and(eq(attachments.ownerId, ownerId), eq(attachments.vehicleId, vehicleId)))
        .orderBy(desc(attachments.createdAt), desc(attachments.id));
      const links = await linksOf(tx, ownerId, vehicleId, null);
      return rows.map((row) => toAttachmentRecord(row, links.get(row.id) ?? []));
    });
  }

  async find(
    ownerId: string,
    vehicleId: string,
    attachmentId: string
  ): Promise<AttachmentRecord | null> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const [row] = await tx
        .select()
        .from(attachments)
        .where(
          and(
            eq(attachments.ownerId, ownerId),
            eq(attachments.vehicleId, vehicleId),
            eq(attachments.id, attachmentId)
          )
        )
        .limit(1);
      if (!row) return null;
      const links = await linksOf(tx, ownerId, vehicleId, [row.id]);
      return toAttachmentRecord(row, links.get(row.id) ?? []);
    });
  }

  /**
   * Read-only inventory for `storage:verify`: every owner's storage keys and sizes, read with
   * each owner's own RLS context through the least-privilege runtime role.
   */
  async inventory(
    ownerIds: readonly string[]
  ): Promise<Array<{ storageKey: string; byteSize: number }>> {
    const result: Array<{ storageKey: string; byteSize: number }> = [];
    for (const ownerId of ownerIds) {
      const rows = await this.db.transaction(async (tx) => {
        // Read-only mode must be set before the first query of the transaction.
        await tx.execute(sql`set transaction read only`);
        await ownerContext(tx, ownerId);
        return tx
          .select({ storageKey: attachments.storageKey, byteSize: attachments.byteSize })
          .from(attachments)
          .where(eq(attachments.ownerId, ownerId));
      });
      result.push(...rows);
    }
    return result;
  }
}

export async function usedBytes(tx: Transaction, ownerId: string): Promise<number> {
  const [row] = await tx
    .select({ used: sql<string>`coalesce(sum(${attachments.byteSize}), 0)::bigint` })
    .from(attachments)
    .where(eq(attachments.ownerId, ownerId));
  return Number(row?.used ?? 0);
}
