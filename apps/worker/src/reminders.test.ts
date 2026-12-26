import { DEFAULT_REMINDER_PREFERENCES } from "@mboard/domain";
import { ReminderEvaluationError, type ReminderClaim } from "@mboard/db";
import { EmailDeliveryError } from "@mboard/integrations/email";
import { describe, expect, it, vi } from "vitest";

import { remindersForClaim, runReminderPass, startReminders } from "./reminders";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = new Date("2026-12-26T06:00:00Z");
const day = "2026-12-26";
const item = (n: number) => ({ id: uuid(n), title: `Synthetic ${n}`, deadlineOn: day });

function claim(owner: number, overrides: Partial<ReminderClaim> = {}): ReminderClaim {
  return {
    ownerId: uuid(owner),
    recipient: `owner-${owner}@example.invalid`,
    digestId: uuid(owner + 100),
    claimToken: uuid(owner + 200),
    deliveryKey: uuid(owner + 300),
    repeat: false,
    facts: {
      preferences: DEFAULT_REMINDER_PREFERENCES,
      vehicles: [
        {
          id: uuid(owner + 400),
          model: "Synthetic M2",
          currentKm: null,
          schedules: [],
          actionItems: [item(owner + 500)],
          bmw: null
        }
      ],
      records: []
    },
    ...overrides
  };
}

function setup(queue: Array<ReminderClaim | Error>, deliver = vi.fn(async () => undefined)) {
  const claimNext = vi.fn(async (_input: unknown, decide: (entry: ReminderClaim) => never[]) => {
    const next = queue.shift();
    if (!next) return null;
    if (next instanceof Error) throw next;
    return { claim: next, reminders: decide(next) };
  });
  const finish = vi.fn(async () => true);
  const recordRun = vi.fn(async () => undefined);
  const log = vi.fn();
  return {
    claimNext,
    finish,
    recordRun,
    log,
    deliver,
    dependencies: {
      repository: { claimNext, finish, recordRun } as never,
      deliver,
      appBaseUrl: "https://mboard.example.invalid",
      now: () => now,
      log
    }
  };
}

describe("the daily reminder pass", () => {
  it("does nothing before 08:00 in Tallinn", async () => {
    const run = setup([claim(1)]);
    const pass = await runReminderPass({
      ...run.dependencies,
      now: () => new Date("2026-12-26T05:59:00Z")
    });
    expect(pass.day).toBeNull();
    expect(run.claimNext).not.toHaveBeenCalled();
    expect(run.recordRun).not.toHaveBeenCalled();
  });

  it("sends one email per claimed user with that claim's delivery key", async () => {
    const quiet = claim(2);
    const run = setup([claim(1), { ...quiet, facts: { ...quiet.facts, vehicles: [] } }, claim(3)]);
    expect(await runReminderPass(run.dependencies)).toMatchObject({ day, sent: 2, nothing: 1 });
    expect(run.deliver).toHaveBeenCalledTimes(2);
    expect(run.deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "owner-1@example.invalid",
        idempotencyKey: `mboard-reminders-${uuid(301)}`,
        email: expect.objectContaining({ subject: "MBoard: 1 reminder for Synthetic M2" })
      })
    );
    expect(run.recordRun).toHaveBeenCalledWith({ day, now, sent: 2, failureCode: null });
  });

  it("tells a refused email from one that may have been delivered", async () => {
    for (const [error, status, failureCode] of [
      [new EmailDeliveryError(422, "refused"), "failed", "email_http_422"],
      [new EmailDeliveryError("network", "refused"), "failed", "email_network"],
      [new EmailDeliveryError("network", "uncertain"), "uncertain", "email_network"],
      [new Error("anything else"), "uncertain", "delivery_error"]
    ] as const) {
      const run = setup(
        [claim(1), claim(2)],
        vi.fn(async (message: { to: string }) => {
          if (message.to.startsWith("owner-1")) throw error;
        }) as never
      );
      expect(await runReminderPass(run.dependencies)).toMatchObject({ sent: 1, failed: 1 });
      expect(run.finish).toHaveBeenCalledWith(expect.anything(), { status, failureCode }, now);
      expect(run.recordRun).toHaveBeenCalledWith({ day, now, sent: 1, failureCode });
    }
  });

  it("never sends an email whose day has passed", async () => {
    const run = setup([claim(1)]);
    const times = [now, now, new Date("2026-12-26T22:00:01Z")];
    await runReminderPass({
      ...run.dependencies,
      now: () => (times.length > 1 ? times.shift()! : times[0]!)
    });
    expect(run.deliver).not.toHaveBeenCalled();
    expect(run.finish).toHaveBeenCalledWith(
      expect.anything(),
      { status: "failed", failureCode: "day_passed" },
      expect.any(Date)
    );
  });

  it("goes on with the next user when one user's facts can't be evaluated", async () => {
    const run = setup([new ReminderEvaluationError(uuid(1)), claim(2)]);
    expect(await runReminderPass(run.dependencies)).toMatchObject({
      sent: 1,
      failed: 1,
      internalError: true
    });
    expect(run.claimNext).toHaveBeenLastCalledWith(
      expect.objectContaining({ skipOwnerIds: [uuid(1)] }),
      expect.anything()
    );
  });

  it("repeats an attempt with what it said before, minus what is no longer true", async () => {
    const kept = { kind: "deadline_due", subjectId: uuid(501), cycleKey: `on:${day}` } as const;
    const repeated = claim(1, { repeat: true });
    const facts = {
      ...repeated.facts,
      vehicles: [{ ...repeated.facts.vehicles[0]!, actionItems: [item(501), item(900)] }],
      records: [
        { ...kept, recordedOn: day, digestId: repeated.digestId },
        { ...kept, subjectId: uuid(777), recordedOn: day, digestId: repeated.digestId }
      ]
    };
    // 900 is new and waits for tomorrow; 777 was closed meanwhile.
    expect(
      remindersForClaim({ ...repeated, facts }, day).map(({ subjectId }) => subjectId)
    ).toEqual([uuid(501)]);
    const run = setup([{ ...repeated, facts }]);
    await runReminderPass(run.dependencies);
    expect(run.deliver).toHaveBeenCalledWith(
      expect.objectContaining({ repeatsEarlierAttempt: true })
    );
  });

  it("logs codes and counts only", async () => {
    const run = setup(
      [claim(1), new Error("owner-1@example.invalid Synthetic")],
      vi.fn(async () => {
        throw new Error("owner-1@example.invalid https://secret");
      }) as never
    );
    await runReminderPass(run.dependencies);
    const logged = JSON.stringify(run.log.mock.calls);
    for (const secret of ["example.invalid", "Synthetic", "secret", uuid(1)])
      expect(logged).not.toContain(secret);
  });

  it("looks again every minute, waits after an internal error and stops on abort", async () => {
    vi.useFakeTimers();
    try {
      const run = setup([]);
      const abort = new AbortController();
      const done = startReminders({ ...run.dependencies, signal: abort.signal });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(run.claimNext).toHaveBeenCalledTimes(2);
      run.claimNext.mockRejectedValueOnce(new Error("synthetic database failure"));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(run.claimNext).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(run.claimNext).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(run.claimNext).toHaveBeenCalledTimes(4);
      abort.abort();
      await done;
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(run.claimNext).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
