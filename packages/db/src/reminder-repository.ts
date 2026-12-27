import { eq, sql } from "drizzle-orm";
import {
  DEFAULT_REMINDER_PREFERENCES,
  REMINDER_KINDS,
  REMINDER_TYPES,
  dailyRunPassedBetween,
  localCalendarDate,
  remindersToSilence,
  type DueReminder,
  type MaintenanceCatalogueKey,
  type ReminderFacts,
  type ReminderPreferences,
  type ReminderRecord,
  type ReminderType
} from "@mboard/domain";
import { z } from "zod";

import type { MBoardDatabase, MBoardTransaction } from "./client";
import { auditRecords, reminderPreferences } from "./schema";

/**
 * Milestone 12d (ADR-028): the web's reminder preferences and preview facts, and the worker's
 * daily claims. The facts come from one database function for both, so the preview and the email
 * always look at the same records.
 */

const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const factsSchema = z.object({
  preferences: z.object({ maintenance: z.boolean(), deadlines: z.boolean(), bmw: z.boolean() }),
  vehicles: z.array(
    z.object({
      id: z.uuid(),
      model: z.string(),
      currentKm: z.number().int().nullable(),
      schedules: z.array(
        z.object({
          id: z.uuid(),
          catalogueKey: z
            .string()
            .transform((key) => key as MaintenanceCatalogueKey)
            .nullable(),
          customName: z.string().nullable(),
          intervalKm: z.number().int().nullable(),
          intervalMonths: z.number().int().nullable(),
          baselineOn: calendarDate.nullable(),
          baselineKm: z.number().int().nullable(),
          performed: z.array(
            z.object({
              eventId: z.uuid(),
              occurredOn: calendarDate,
              occurredOnLatest: calendarDate.nullable(),
              odometerKm: z.number().int().nullable(),
              odometerPrecision: z.enum(["exact", "approximate"]).nullable()
            })
          )
        })
      ),
      actionItems: z.array(z.object({ id: z.uuid(), title: z.string(), deadlineOn: calendarDate })),
      bmw: z
        .object({
          id: z.uuid(),
          status: z.enum(["reauthorization_required", "authorization_pending", "mapping_required"]),
          stateVersion: z.number().int(),
          tokenVersion: z.number().int(),
          since: z.coerce.date()
        })
        .nullable()
    })
  ),
  records: z.array(
    z.object({
      kind: z.enum(REMINDER_KINDS),
      subjectId: z.uuid(),
      cycleKey: z.string(),
      recordedOn: calendarDate,
      digestId: z.uuid().nullable()
    })
  )
});

/** Each record also names the email it went into; `null` when it was silenced. */
export type StoredReminderFacts = Omit<ReminderFacts, "records"> & {
  records: ReadonlyArray<ReminderRecord & { digestId: string | null }>;
};

const claimSchema = z.object({
  ownerId: z.uuid(),
  recipient: z.string().min(3),
  digestId: z.uuid(),
  claimToken: z.uuid(),
  deliveryKey: z.uuid(),
  repeat: z.boolean(),
  facts: z.unknown()
});

type StoredPreferences = typeof reminderPreferences.$inferSelect;

function toPreferences(row: StoredPreferences | undefined): ReminderPreferences {
  if (!row) return { ...DEFAULT_REMINDER_PREFERENCES };
  return { maintenance: row.maintenance, deadlines: row.deadlines, bmw: row.bmw };
}

const CHANGED_AT = {
  maintenance: "maintenanceChangedAt",
  deadlines: "deadlinesChangedAt",
  bmw: "bmwChangedAt"
} as const satisfies Record<ReminderType, keyof StoredPreferences>;

async function ownerContext(tx: MBoardTransaction, ownerId: string): Promise<void> {
  await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
}

async function readFacts(tx: MBoardTransaction): Promise<StoredReminderFacts> {
  const result = await tx.execute<{ facts: unknown }>(sql`select public.reminder_facts() as facts`);
  return factsSchema.parse(result.rows[0]?.facts);
}

/** Settings › Account, in the signed-in user's own context. */
export class ReminderSettingsRepository {
  constructor(private readonly db: MBoardDatabase) {}

  async preferences(ownerId: string): Promise<ReminderPreferences> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      const [row] = await tx
        .select()
        .from(reminderPreferences)
        .where(eq(reminderPreferences.ownerId, ownerId));
      return toPreferences(row);
    });
  }

  async facts(ownerId: string): Promise<StoredReminderFacts> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      return readFacts(tx);
    });
  }

  /**
   * Moves the switches. Turning a type back on after a daily run passed records everything that is
   * already triggered as silenced, in the same transaction, so only future thresholds send. The
   * lock is the one the worker's claim takes, so a run sees the change completely or not at all.
   */
  async update(
    ownerId: string,
    changes: Partial<ReminderPreferences>,
    now: Date = new Date()
  ): Promise<ReminderPreferences> {
    return this.db.transaction(async (tx) => {
      await ownerContext(tx, ownerId);
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`mboard-reminders:${ownerId}`}, 0))`
      );
      const [row] = await tx
        .select()
        .from(reminderPreferences)
        .where(eq(reminderPreferences.ownerId, ownerId));
      const before = toPreferences(row);
      const changed = REMINDER_TYPES.filter(
        (type) => changes[type] !== undefined && changes[type] !== before[type]
      );
      if (changed.length === 0) return before;

      const after: ReminderPreferences = { ...before, ...changes };
      const moved = Object.fromEntries(changed.map((type) => [CHANGED_AT[type], now]));
      await tx
        .insert(reminderPreferences)
        .values({ ownerId, ...after, ...moved })
        .onConflictDoUpdate({
          target: reminderPreferences.ownerId,
          set: { ...after, ...moved, updatedAt: now }
        });

      const missed = changed.filter((type) => {
        const offSince = row?.[CHANGED_AT[type]];
        return after[type] && (!offSince || dailyRunPassedBetween(offSince, now));
      });
      if (missed.length > 0) {
        const facts = await readFacts(tx);
        const today = localCalendarDate(now);
        for (const type of missed)
          for (const record of remindersToSilence(facts, type, today))
            await tx.execute(
              sql`insert into reminder_records (owner_id, vehicle_id, kind, subject_id, cycle_key, recorded_on)
                  values (${ownerId}, ${record.vehicleId}, ${record.kind}, ${record.subjectId}, ${record.cycleKey}, ${record.recordedOn})
                  on conflict do nothing`
            );
      }

      const state = (type: ReminderType) => `${type}: ${after[type] ? "on" : "off"}`;
      await tx.insert(auditRecords).values({
        ownerId,
        actorUserId: ownerId,
        action: "account.reminders_changed",
        entityType: "user",
        entityId: ownerId,
        safeSummary: `Owner changed email reminders (${changed.map(state).join(", ")}).`
      });
      return after;
    });
  }
}

export type ReminderClaim = {
  ownerId: string;
  recipient: string;
  digestId: string;
  claimToken: string;
  /** The idempotency key for the email provider. */
  deliveryKey: string;
  /** An earlier attempt with this key may already have been delivered. */
  repeat: boolean;
  facts: StoredReminderFacts;
};

export type ReminderOutcome =
  { status: "sent" } | { status: "failed" | "uncertain"; failureCode: string };

/** Raised when one user's facts can't be evaluated; the run goes on with the next user. */
export class ReminderEvaluationError extends Error {
  constructor(readonly ownerId: string) {
    super("reminder_evaluation_failed");
    this.name = "ReminderEvaluationError";
  }
}

/** The worker's daily run, through the functions of migration 0023 only. */
export class ReminderRunRepository {
  constructor(private readonly db: MBoardDatabase) {}

  /**
   * Claims the next user whose email for `day` is open and records what `decide` puts into it, in
   * one transaction; only then may the caller send. `null`: nobody is left. Reminders of a repeated
   * attempt are already recorded, so `decide` can't add any.
   */
  async claimNext(
    input: { day: string; now: Date; skipOwnerIds: readonly string[] },
    decide: (claim: ReminderClaim) => readonly DueReminder[]
  ): Promise<{ claim: ReminderClaim; reminders: readonly DueReminder[] } | null> {
    return this.db.transaction(async (tx) => {
      const result = await tx.execute<{ claim: unknown }>(
        sql`select public.claim_reminder_digest(
              ${input.day}::date,
              ${input.now.toISOString()}::timestamptz,
              ${`{${input.skipOwnerIds.join(",")}}`}::uuid[]
            ) as claim`
      );
      const row = result.rows[0]?.claim;
      if (!row) return null;
      const { facts, ...held } = claimSchema.parse(row);
      try {
        const claim: ReminderClaim = { ...held, facts: factsSchema.parse(facts) };
        const reminders = decide(claim);
        if (!claim.repeat) {
          const records = reminders.map(({ vehicleId, kind, subjectId, cycleKey }) => ({
            vehicleId,
            kind,
            subjectId,
            cycleKey
          }));
          await tx.execute(
            sql`select public.record_reminder_digest(
                  ${claim.ownerId}::uuid, ${claim.digestId}::uuid, ${claim.claimToken}::uuid,
                  ${JSON.stringify(records)}::jsonb
                )`
          );
        }
        return { claim, reminders };
      } catch {
        // Rolls the claim back; the message is a fixed code because the cause may quote records.
        throw new ReminderEvaluationError(held.ownerId);
      }
    });
  }

  /** `false` when another worker has taken the claim over meanwhile. */
  async finish(claim: ReminderClaim, outcome: ReminderOutcome, now: Date): Promise<boolean> {
    const failureCode = outcome.status === "sent" ? null : outcome.failureCode;
    const result = await this.db.execute<{ finished: boolean }>(
      sql`select public.finish_reminder_digest(
            ${claim.ownerId}::uuid, ${claim.digestId}::uuid, ${claim.claimToken}::uuid,
            ${outcome.status}, ${failureCode}, ${now.toISOString()}::timestamptz
          ) as finished`
    );
    return result.rows[0]?.finished === true;
  }

  /** Administration → Health. */
  async recordRun(input: {
    day: string;
    now: Date;
    sent: number;
    failureCode: string | null;
  }): Promise<void> {
    await this.db.execute(
      sql`select public.record_reminder_run(
            ${input.day}::date, ${input.now.toISOString()}::timestamptz, ${input.sent}::int, ${input.failureCode}::text
          )`
    );
  }
}
