import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  importPlanCounts,
  planCarDataImport,
  planFactEdits,
  quotaDecision,
  sameVin,
  type FactEdit,
  type FactoryErrorCode,
  type FactoryFactRecord,
  type FactoryImageInfo,
  type FactoryOptionRecord,
  type FactoryRepositoryPort,
  type FactoryResult,
  type FactoryState,
  type ImportApplyInput,
  type ImportApplyOutcome,
  type ImportPlan,
  type NewAttachment,
  type OptionInput,
  type OptionsAdded,
  type OwnImageInput,
  type OwnImageOutcome,
  type VehicleImageSource
} from "@mboard/domain";

import { linksOf, lockOwnerAttachments, usedBytes } from "./attachment-repository";
import type { MBoardDatabase } from "./client";
import {
  attachments,
  auditRecords,
  factoryAttachments,
  factoryFacts,
  factoryOptions,
  vehicles
} from "./schema";

type Transaction = Parameters<Parameters<MBoardDatabase["transaction"]>[0]>[0];
type Failure = { ok: false; error: FactoryErrorCode };

class ResultAbort extends Error {
  constructor(readonly result: Failure) {
    super("Factory specification transaction aborted with a domain result.");
  }
}

function fail(error: FactoryErrorCode): Failure {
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

/**
 * Serializes every factory specification write of one vehicle (import, fact edits, options and
 * the image). Lock order: the vehicle row (share), this lock, then the owner's attachment lock.
 */
export async function lockFactory(
  tx: Transaction,
  ownerId: string,
  vehicleId: string
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${ownerId}:factory:${vehicleId}`}, 0))`
  );
}

/** Share-locks the owner's active vehicle and returns its VIN (or `undefined` when missing). */
async function lockActiveVehicle(
  tx: Transaction,
  ownerId: string,
  vehicleId: string
): Promise<{ vin: string | null } | undefined> {
  const [row] = await tx
    .select({ vin: vehicles.vin })
    .from(vehicles)
    .where(
      and(eq(vehicles.ownerId, ownerId), eq(vehicles.id, vehicleId), isNull(vehicles.archivedAt))
    )
    .for("share")
    .limit(1);
  return row;
}

async function audit(
  tx: Transaction,
  input: { ownerId: string; vehicleId: string; action: string; summary: string }
): Promise<void> {
  // Safe summaries only: counts and kinds, never values, codes, names or the VIN.
  await tx.insert(auditRecords).values({
    ownerId: input.ownerId,
    actorUserId: input.ownerId,
    vehicleId: input.vehicleId,
    action: input.action,
    entityType: "factory_specification",
    entityId: input.vehicleId,
    safeSummary: input.summary
  });
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

type FactRow = typeof factoryFacts.$inferSelect;
type OptionRow = typeof factoryOptions.$inferSelect;

function toFact(row: FactRow): FactoryFactRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    vehicleId: row.vehicleId,
    key: row.key,
    label: row.label,
    value: row.value,
    code: row.code,
    rawValue: row.rawValue,
    source: row.source,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

function toOption(row: OptionRow): FactoryOptionRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    vehicleId: row.vehicleId,
    code: row.code,
    nameOverride: row.nameOverride,
    source: row.source,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

async function readFacts(tx: Transaction, ownerId: string, vehicleId: string) {
  const rows = await tx
    .select()
    .from(factoryFacts)
    .where(and(eq(factoryFacts.ownerId, ownerId), eq(factoryFacts.vehicleId, vehicleId)))
    .orderBy(asc(factoryFacts.createdAt), asc(factoryFacts.id));
  return rows.map(toFact);
}

async function readOptions(tx: Transaction, ownerId: string, vehicleId: string) {
  const rows = await tx
    .select()
    .from(factoryOptions)
    .where(and(eq(factoryOptions.ownerId, ownerId), eq(factoryOptions.vehicleId, vehicleId)))
    .orderBy(asc(factoryOptions.code));
  return rows.map(toOption);
}

async function readImage(
  tx: Transaction,
  ownerId: string,
  vehicleId: string
): Promise<(FactoryImageInfo & { storageKey: string }) | null> {
  const [row] = await tx
    .select({
      attachmentId: attachments.id,
      sha256: attachments.sha256,
      storageKey: attachments.storageKey,
      source: factoryAttachments.imageSource
    })
    .from(factoryAttachments)
    .innerJoin(
      attachments,
      and(
        eq(attachments.ownerId, factoryAttachments.ownerId),
        eq(attachments.vehicleId, factoryAttachments.vehicleId),
        eq(attachments.id, factoryAttachments.attachmentId)
      )
    )
    .where(
      and(
        eq(factoryAttachments.ownerId, ownerId),
        eq(factoryAttachments.vehicleId, vehicleId),
        eq(factoryAttachments.role, "vehicle_image")
      )
    )
    .limit(1);
  if (!row) return null;
  const links = await linksOf(tx, ownerId, vehicleId, [row.attachmentId]);
  return {
    ...row,
    source: row.source === "owner" ? "owner" : "cardata_archive",
    linkCount: links.get(row.attachmentId)?.length ?? 0
  };
}

/**
 * Removes the vehicle image link (the caller holds the factory lock and the owner's attachment
 * lock). A file left without any link is deleted only when `deleteOrphan`; otherwise the result
 * asks for confirmation. Returns the storage key to remove after the commit.
 */
async function detachImage(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  image: { attachmentId: string; storageKey: string },
  deleteOrphan: boolean
): Promise<{ ok: true; deletedStorageKey: string | null } | Failure> {
  await tx
    .delete(factoryAttachments)
    .where(
      and(
        eq(factoryAttachments.ownerId, ownerId),
        eq(factoryAttachments.vehicleId, vehicleId),
        eq(factoryAttachments.attachmentId, image.attachmentId),
        eq(factoryAttachments.role, "vehicle_image")
      )
    );
  const remaining = await linksOf(tx, ownerId, vehicleId, [image.attachmentId]);
  if (remaining.has(image.attachmentId)) return { ok: true, deletedStorageKey: null };
  if (!deleteOrphan) return fail("file_deletion_confirmation_required");
  await tx
    .delete(attachments)
    .where(
      and(
        eq(attachments.ownerId, ownerId),
        eq(attachments.vehicleId, vehicleId),
        eq(attachments.id, image.attachmentId)
      )
    );
  return { ok: true, deletedStorageKey: image.storageKey };
}

/**
 * Links a stored picture as the vehicle image in place of the current one (the caller holds the
 * factory lock). A replaced file without another link is removed after the commit; the quota counts
 * without it.
 */
async function replaceImage(
  tx: Transaction,
  ownerId: string,
  vehicleId: string,
  current: { attachmentId: string; storageKey: string } | null,
  next: { attachment: NewAttachment; source: VehicleImageSource; quotaBytes: number }
): Promise<{ ok: true; removedStorageKeys: string[] } | Failure> {
  await lockOwnerAttachments(tx, ownerId);
  const removedStorageKeys: string[] = [];
  if (current) {
    const detached = await detachImage(tx, ownerId, vehicleId, current, true);
    if (!detached.ok) return detached;
    if (detached.deletedStorageKey) removedStorageKeys.push(detached.deletedStorageKey);
  }
  const decision = quotaDecision(
    await usedBytes(tx, ownerId),
    next.attachment.byteSize,
    next.quotaBytes
  );
  if (!decision.ok) return fail("quota_exceeded");
  const [row] = await tx
    .insert(attachments)
    .values({ ownerId, vehicleId, ...next.attachment })
    .returning({ id: attachments.id });
  if (!row) throw new Error("Vehicle image insert did not return a row.");
  await tx.insert(factoryAttachments).values({
    ownerId,
    vehicleId,
    attachmentId: row.id,
    role: "vehicle_image",
    imageSource: next.source
  });
  return { ok: true, removedStorageKeys };
}

function importSummary(plan: ImportPlan): string {
  const counts = importPlanCounts(plan);
  const image =
    counts.image === "new"
      ? "image added"
      : counts.image === "replaced"
        ? "image replaced"
        : counts.image === "unchanged"
          ? "image unchanged"
          : counts.image === "kept_own"
            ? "own picture kept"
            : "no image in the archive";
  return `Owner imported a BMW CarData archive: ${plural(counts.factsSet, "fact")} set, ${counts.factsChanged} changed, ${counts.factsKept} kept as entered; ${plural(counts.optionsAdded, "option")} added, ${counts.optionsRemoved} removed; ${image}.`;
}

/**
 * Owner-scoped factory specification persistence. Each method runs in one transaction with the
 * transaction-local RLS owner context and explicit owner/vehicle predicates.
 */
export class FactoryRepository implements FactoryRepositoryPort {
  constructor(private readonly db: MBoardDatabase) {}

  private async inTransaction<T>(
    ownerId: string,
    work: (tx: Transaction) => Promise<FactoryResult<T>>
  ): Promise<FactoryResult<T>> {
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
        details.constraint === "factory_options_owner_vehicle_code_unique"
      )
        return fail("option_exists");
      if (details.code === "23505" && details.constraint === "factory_facts_custom_label_unique")
        return fail("duplicate_custom_label");
      throw error;
    }
  }

  async read(ownerId: string, vehicleId: string): Promise<FactoryState> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const facts = await readFacts(tx, ownerId, vehicleId);
      const options = await readOptions(tx, ownerId, vehicleId);
      const image = await readImage(tx, ownerId, vehicleId);
      return {
        facts,
        options,
        image: image
          ? {
              attachmentId: image.attachmentId,
              sha256: image.sha256,
              linkCount: image.linkCount,
              source: image.source
            }
          : null
      };
    });
  }

  async applyImport(
    ownerId: string,
    vehicleId: string,
    input: ImportApplyInput
  ): Promise<FactoryResult<ImportApplyOutcome>> {
    return this.inTransaction(ownerId, async (tx) => {
      const vehicle = await lockActiveVehicle(tx, ownerId, vehicleId);
      if (!vehicle) return fail("not_found");
      if (!vehicle.vin) return fail("vehicle_vin_missing");
      if (!sameVin(vehicle.vin, input.vin)) return fail("archive_vin_mismatch");
      await lockFactory(tx, ownerId, vehicleId);
      const facts = await readFacts(tx, ownerId, vehicleId);
      const options = await readOptions(tx, ownerId, vehicleId);
      const image = await readImage(tx, ownerId, vehicleId);
      // The plan is recomputed under the lock, so a concurrent change is never overwritten.
      const plan = planCarDataImport(
        input.archive,
        { facts, options, image },
        input.image?.attachment.sha256 ?? null
      );
      const now = new Date();

      for (const change of plan.facts) {
        if (change.kind === "kept") continue;
        const values = {
          value: change.after.value,
          code: change.after.code,
          rawValue: change.rawValue,
          source: "cardata_archive" as const,
          updatedAt: now
        };
        if (change.kind === "set")
          await tx.insert(factoryFacts).values({ ownerId, vehicleId, key: change.key, ...values });
        else
          await tx
            .update(factoryFacts)
            .set(values)
            .where(
              and(
                eq(factoryFacts.ownerId, ownerId),
                eq(factoryFacts.vehicleId, vehicleId),
                eq(factoryFacts.key, change.key),
                eq(factoryFacts.source, "cardata_archive")
              )
            );
      }
      if (plan.options.added.length > 0)
        await tx.insert(factoryOptions).values(
          plan.options.added.map((code) => ({
            ownerId,
            vehicleId,
            code,
            source: "cardata_archive" as const
          }))
        );
      if (plan.options.removed.length > 0)
        await tx
          .delete(factoryOptions)
          .where(
            and(
              eq(factoryOptions.ownerId, ownerId),
              eq(factoryOptions.vehicleId, vehicleId),
              eq(factoryOptions.source, "cardata_archive"),
              inArray(factoryOptions.code, plan.options.removed)
            )
          );

      let removedStorageKeys: string[] = [];
      let imageAttached = false;
      if (input.image && (plan.image === "new" || plan.image === "replaced")) {
        const replaced = await replaceImage(tx, ownerId, vehicleId, image, {
          attachment: input.image.attachment,
          source: "cardata_archive",
          quotaBytes: input.quotaBytes
        });
        if (!replaced.ok) return replaced;
        removedStorageKeys = replaced.removedStorageKeys;
        imageAttached = true;
      }
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "factory.imported",
        summary: importSummary(plan)
      });
      return { ok: true, value: { plan, imageAttached, removedStorageKeys } };
    });
  }

  async saveFacts(
    ownerId: string,
    vehicleId: string,
    edits: FactEdit[]
  ): Promise<FactoryResult<FactoryFactRecord[]>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId))) return fail("not_found");
      await lockFactory(tx, ownerId, vehicleId);
      const current = await readFacts(tx, ownerId, vehicleId);
      const plan = planFactEdits(current, edits);
      if (!plan.ok) return plan;
      const { upserts, deleteIds } = plan.value;
      const now = new Date();
      if (deleteIds.length > 0)
        await tx
          .delete(factoryFacts)
          .where(
            and(
              eq(factoryFacts.ownerId, ownerId),
              eq(factoryFacts.vehicleId, vehicleId),
              inArray(factoryFacts.id, deleteIds)
            )
          );
      for (const upsert of upserts) {
        // A hand edit takes the chosen manual source and drops the import's original text.
        const values = {
          label: upsert.label,
          value: upsert.value,
          code: upsert.code,
          rawValue: null,
          source: upsert.source,
          updatedAt: now
        };
        if (upsert.existingId)
          await tx
            .update(factoryFacts)
            .set(values)
            .where(
              and(
                eq(factoryFacts.ownerId, ownerId),
                eq(factoryFacts.vehicleId, vehicleId),
                eq(factoryFacts.id, upsert.existingId)
              )
            );
        else
          await tx.insert(factoryFacts).values({ ownerId, vehicleId, key: upsert.key, ...values });
      }
      if (upserts.length > 0 || deleteIds.length > 0) {
        const sources = [...new Set(upserts.map((upsert) => upsert.source))]
          .map((source) => (source === "air_report" ? "BMW AIR report" : "own entry"))
          .join(" and ");
        await audit(tx, {
          ownerId,
          vehicleId,
          action: "factory.facts_updated",
          summary: `Owner saved ${plural(upserts.length, "factory fact")}${sources ? ` (${sources})` : ""} and removed ${deleteIds.length}.`
        });
      }
      return { ok: true, value: await readFacts(tx, ownerId, vehicleId) };
    });
  }

  async addOption(
    ownerId: string,
    vehicleId: string,
    input: OptionInput
  ): Promise<FactoryResult<FactoryOptionRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId))) return fail("not_found");
      await lockFactory(tx, ownerId, vehicleId);
      const [existing] = await tx
        .select({ id: factoryOptions.id })
        .from(factoryOptions)
        .where(
          and(
            eq(factoryOptions.ownerId, ownerId),
            eq(factoryOptions.vehicleId, vehicleId),
            eq(factoryOptions.code, input.code)
          )
        )
        .limit(1);
      if (existing) return fail("option_exists");
      const [row] = await tx
        .insert(factoryOptions)
        .values({
          ownerId,
          vehicleId,
          code: input.code,
          nameOverride: input.name,
          source: input.source
        })
        .returning();
      if (!row) throw new Error("Factory option insert did not return a row.");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "factory.option_added",
        summary: `Owner added an option code by hand (${input.source === "air_report" ? "BMW AIR report" : "own entry"}).`
      });
      return { ok: true, value: toOption(row) };
    });
  }

  async addOptions(
    ownerId: string,
    vehicleId: string,
    inputs: OptionInput[]
  ): Promise<FactoryResult<OptionsAdded<FactoryOptionRecord>>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId))) return fail("not_found");
      await lockFactory(tx, ownerId, vehicleId);
      // Read under the lock: another tab or an import may have added some meanwhile.
      const existing = new Set(
        (await readOptions(tx, ownerId, vehicleId)).map((option) => option.code)
      );
      const missing = inputs.filter((input) => !existing.has(input.code));
      const skipped = inputs.length - missing.length;
      if (missing.length === 0) return { ok: true, value: { added: [], skipped } };
      const rows = await tx
        .insert(factoryOptions)
        .values(
          missing.map((input) => ({
            ownerId,
            vehicleId,
            code: input.code,
            nameOverride: input.name,
            source: input.source
          }))
        )
        .returning();
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "factory.options_added",
        summary: `Owner added ${plural(rows.length, "option code")} from a list; ${skipped} already listed.`
      });
      return { ok: true, value: { added: rows.map(toOption), skipped } };
    });
  }

  async renameOption(
    ownerId: string,
    vehicleId: string,
    code: string,
    nameOverride: string | null
  ): Promise<FactoryResult<FactoryOptionRecord>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId))) return fail("not_found");
      await lockFactory(tx, ownerId, vehicleId);
      const [row] = await tx
        .update(factoryOptions)
        .set({ nameOverride, updatedAt: new Date() })
        .where(
          and(
            eq(factoryOptions.ownerId, ownerId),
            eq(factoryOptions.vehicleId, vehicleId),
            eq(factoryOptions.code, code)
          )
        )
        .returning();
      if (!row) return fail("not_found");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "factory.option_renamed",
        summary: nameOverride ? "Owner renamed an option code." : "Owner cleared an option name."
      });
      return { ok: true, value: toOption(row) };
    });
  }

  async removeOption(
    ownerId: string,
    vehicleId: string,
    code: string
  ): Promise<FactoryResult<true>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId))) return fail("not_found");
      await lockFactory(tx, ownerId, vehicleId);
      const [row] = await tx
        .delete(factoryOptions)
        .where(
          and(
            eq(factoryOptions.ownerId, ownerId),
            eq(factoryOptions.vehicleId, vehicleId),
            eq(factoryOptions.code, code)
          )
        )
        .returning({ source: factoryOptions.source });
      if (!row) return fail("not_found");
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "factory.option_removed",
        summary: `Owner removed an option code (${row.source === "cardata_archive" ? "from the CarData archive" : row.source === "air_report" ? "BMW AIR report" : "own entry"}).`
      });
      return { ok: true, value: true };
    });
  }

  async setOwnImage(
    ownerId: string,
    vehicleId: string,
    input: OwnImageInput
  ): Promise<FactoryResult<OwnImageOutcome>> {
    return this.inTransaction<OwnImageOutcome>(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId))) return fail("not_found");
      await lockFactory(tx, ownerId, vehicleId);
      const image = await readImage(tx, ownerId, vehicleId);
      if (image?.source === "owner" && image.sha256 === input.attachment.sha256)
        return { ok: true, value: { change: "unchanged", removedStorageKeys: [] } };
      const replaced = await replaceImage(tx, ownerId, vehicleId, image, {
        attachment: input.attachment,
        source: "owner",
        quotaBytes: input.quotaBytes
      });
      if (!replaced.ok) return replaced;
      await audit(tx, {
        ownerId,
        vehicleId,
        action: image ? "factory.image_replaced" : "factory.image_added",
        summary: image
          ? "Owner replaced the vehicle image with an own picture."
          : "Owner added an own picture as the vehicle image."
      });
      return {
        ok: true,
        value: {
          change: image ? "replaced" : "added",
          removedStorageKeys: replaced.removedStorageKeys
        }
      };
    });
  }

  async removeImage(
    ownerId: string,
    vehicleId: string,
    confirmFileDeletion: boolean
  ): Promise<FactoryResult<{ fileDeleted: boolean; deletedStorageKey: string | null }>> {
    return this.inTransaction(ownerId, async (tx) => {
      if (!(await lockActiveVehicle(tx, ownerId, vehicleId))) return fail("not_found");
      await lockFactory(tx, ownerId, vehicleId);
      await lockOwnerAttachments(tx, ownerId);
      const image = await readImage(tx, ownerId, vehicleId);
      if (!image) return fail("not_found");
      const detached = await detachImage(tx, ownerId, vehicleId, image, confirmFileDeletion);
      if (!detached.ok) return detached;
      const fileDeleted = detached.deletedStorageKey !== null;
      await audit(tx, {
        ownerId,
        vehicleId,
        action: "factory.image_removed",
        summary: fileDeleted
          ? "Owner removed the vehicle image and deleted the file."
          : "Owner removed the vehicle image; the file stays attached elsewhere."
      });
      return {
        ok: true,
        value: { fileDeleted, deletedStorageKey: detached.deletedStorageKey }
      };
    });
  }
}
