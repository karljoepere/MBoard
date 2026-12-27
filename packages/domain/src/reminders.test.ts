import { describe, expect, it } from "vitest";

import { evaluateDueStatus } from "./maintenance";
import {
  DEFAULT_REMINDER_PREFERENCES,
  buildReminderDigest,
  dailyRunPassedBetween,
  dueReminders,
  maintenanceCycleKey,
  maintenanceReminderText,
  reminderRunDay,
  remindersToSilence,
  type DueReminder,
  type ReminderFacts,
  type ReminderRecord,
  type ReminderSchedule,
  type ReminderVehicle
} from "./reminders";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const schedule = (overrides: Partial<ReminderSchedule> = {}): ReminderSchedule => ({
  id: uuid(1),
  catalogueKey: "engine_oil_filter",
  customName: null,
  intervalKm: 10_000,
  intervalMonths: 12,
  baselineOn: "2026-01-15",
  baselineKm: 50_000,
  performed: [],
  ...overrides
});

const vehicle = (overrides: Partial<ReminderVehicle> = {}): ReminderVehicle => ({
  id: uuid(100),
  model: "Synthetic M2",
  currentKm: 52_000,
  schedules: [],
  actionItems: [],
  bmw: null,
  ...overrides
});

const facts = (
  vehicles: ReminderVehicle[],
  records: ReminderRecord[] = [],
  preferences = DEFAULT_REMINDER_PREFERENCES
): ReminderFacts => ({ vehicles, records, preferences });

const recordAll = (reminders: DueReminder[], recordedOn: string): ReminderRecord[] =>
  reminders.map(({ kind, subjectId, cycleKey }) => ({ kind, subjectId, cycleKey, recordedOn }));

/** Runs the daily email once per step and returns the kinds (and texts) each day sent. */
function simulate(steps: Array<{ day: string; vehicle: ReminderVehicle }>) {
  const records: ReminderRecord[] = [];
  return steps.map(({ day, vehicle: current }) => {
    const due = dueReminders(facts([current], records), day);
    records.push(...recordAll(due, day));
    return due.map(({ kind }) => kind);
  });
}

describe("maintenance reminders", () => {
  it("sends coming up once and due once when the distance comes first", () => {
    const at = (day: string, currentKm: number) => ({
      day,
      vehicle: vehicle({ currentKm, schedules: [schedule()] })
    });
    expect(
      simulate([
        at("2026-06-01", 58_999),
        at("2026-06-02", 59_000),
        at("2026-06-03", 59_400),
        at("2026-06-10", 60_000),
        at("2026-06-11", 60_300)
      ])
    ).toEqual([[], ["maintenance_approaching"], [], ["maintenance_due"], []]);
  });

  it("sends coming up once and due once when the time comes first", () => {
    const at = (day: string) => ({ day, vehicle: vehicle({ schedules: [schedule()] }) });
    expect(
      simulate([
        at("2026-12-15"),
        at("2026-12-16"),
        at("2027-01-14"),
        at("2027-01-15"),
        at("2027-01-16")
      ])
    ).toEqual([[], ["maintenance_approaching"], [], ["maintenance_due"], []]);
  });

  it("sends one line when both thresholds are reached on the same day", () => {
    const both = vehicle({ currentKm: 60_000, schedules: [schedule()] });
    const due = dueReminders(facts([both]), "2027-01-15");
    expect(due.map(({ kind }) => kind)).toEqual(["maintenance_due"]);
    expect(due[0]?.text).toBe("Engine oil and filter · due today");
  });

  it("skips coming up when the work is due at the first look", () => {
    const overdue = vehicle({ schedules: [schedule()] });
    expect(
      simulate([
        { day: "2027-03-01", vehicle: overdue },
        { day: "2027-03-02", vehicle: overdue }
      ])
    ).toEqual([["maintenance_due"], []]);
  });

  it("sends no due email when the work is logged after coming up, then starts a new cycle", () => {
    const logged = schedule({
      performed: [
        {
          eventId: uuid(9),
          occurredOn: "2027-01-10",
          occurredOnLatest: null,
          odometerKm: 53_000,
          odometerPrecision: "exact"
        }
      ]
    });
    expect(
      simulate([
        { day: "2026-12-20", vehicle: vehicle({ schedules: [schedule()] }) },
        { day: "2027-01-15", vehicle: vehicle({ currentKm: 53_000, schedules: [logged] }) },
        { day: "2027-12-11", vehicle: vehicle({ currentKm: 54_000, schedules: [logged] }) },
        { day: "2028-01-10", vehicle: vehicle({ currentKm: 54_000, schedules: [logged] }) }
      ])
    ).toEqual([["maintenance_approaching"], [], ["maintenance_approaching"], ["maintenance_due"]]);
  });

  it("keeps the cycle for a new odometer reading and never steps back from due", () => {
    const evaluate = (currentKm: number | null) =>
      evaluateDueStatus({ schedule: schedule(), performed: [], currentKm, today: "2026-06-01" });
    const key = maintenanceCycleKey(evaluate(52_000));
    expect(key).toBe("km:60000|on:2027-01-15");
    expect(maintenanceCycleKey(evaluate(61_000))).toBe(key);
    expect(maintenanceCycleKey(evaluate(null))).toBe(key);
    // A corrected, lower reading after the due email: approaching again, but nothing new.
    expect(
      simulate([
        { day: "2026-06-01", vehicle: vehicle({ currentKm: 60_100, schedules: [schedule()] }) },
        { day: "2026-06-02", vehicle: vehicle({ currentKm: 59_500, schedules: [schedule()] }) }
      ])
    ).toEqual([["maintenance_due"], []]);
  });

  it("changes the cycle with the interval and the baseline", () => {
    const key = (overrides: Partial<ReminderSchedule>) =>
      maintenanceCycleKey(
        evaluateDueStatus({
          schedule: schedule(overrides),
          performed: [],
          currentKm: 52_000,
          today: "2026-06-01"
        })
      );
    const keys = [
      key({}),
      key({ intervalKm: 15_000 }),
      key({ intervalMonths: 24 }),
      key({ baselineKm: 51_000 }),
      key({ intervalKm: null }),
      key({ intervalMonths: null })
    ];
    expect(new Set(keys).size).toBe(keys.length);
    for (const value of keys) expect(value).toMatch(/^[a-z0-9:|-]{1,80}$/);
  });

  it("sends nothing for an unknown status", () => {
    const noReading = vehicle({
      currentKm: null,
      schedules: [schedule({ intervalMonths: null })]
    });
    const noBaseline = vehicle({ schedules: [schedule({ baselineKm: null, baselineOn: null })] });
    for (const unknown of [noReading, noBaseline])
      expect(dueReminders(facts([unknown]), "2030-01-01")).toEqual([]);
  });
});

describe("maintenance wording", () => {
  const text = (overrides: Partial<ReminderSchedule>, currentKm: number | null, today: string) => {
    const entry = schedule(overrides);
    return maintenanceReminderText(
      evaluateDueStatus({
        schedule: entry,
        performed: entry.performed.map((item) => ({
          ...item,
          scheduleId: entry.id,
          performed: true
        })),
        currentKm,
        today
      })
    );
  };

  it("names each known dimension", () => {
    expect(text({}, 59_200, "2026-06-01")).toBe("due in 800 km or by 15 Jan 2027");
    expect(text({ intervalMonths: null }, 59_200, "2026-06-01")).toBe("due in 800 km");
    expect(text({ intervalKm: null }, 59_200, "2027-01-01")).toBe("due by 15 Jan 2027");
    expect(text({}, 60_000, "2026-06-01")).toBe("due now");
    expect(text({ baselineOn: "2025-09-23" }, 52_000, "2026-12-26")).toBe(
      "overdue since 23 Sept 2026"
    );
    expect(text({}, 61_200, "2026-06-01")).toBe("overdue by 1,200 km");
    expect(text({}, 61_200, "2027-02-01")).toBe("overdue since 15 Jan 2027 and by 1,200 km");
  });

  it("leaves an unknown distance out instead of showing zero", () => {
    const unknown = text({}, null, "2027-01-01");
    expect(unknown).toBe("due by 15 Jan 2027");
    expect(unknown).not.toMatch(/\b0\b|km/);
    expect(text({ baselineKm: null }, 52_000, "2027-02-01")).toBe("overdue since 15 Jan 2027");
  });

  it("marks approximate anchors", () => {
    const approximate = {
      baselineOn: null,
      baselineKm: null,
      performed: [
        {
          eventId: uuid(9),
          occurredOn: "2026-01-01",
          occurredOnLatest: "2026-01-31",
          odometerKm: 50_000,
          odometerPrecision: "approximate" as const
        }
      ]
    };
    expect(text(approximate, 59_200, "2026-06-01")).toBe("due in ≈800 km or by ≈1 Jan 2027");
    expect(text(approximate, 61_000, "2026-06-01")).toBe("overdue by ≈1,000 km");
    expect(text(approximate, 60_000, "2026-06-01")).toBe("≈due now");
  });
});

describe("deadline reminders", () => {
  const item = (deadlineOn: string) => ({ id: uuid(50), title: "Replace the wiper", deadlineOn });
  const at = (day: string, deadlineOn: string | null) => ({
    day,
    vehicle: vehicle({ actionItems: deadlineOn ? [item(deadlineOn)] : [] })
  });

  it("sends 7 days before and on the day", () => {
    const deadline = "2027-01-10";
    expect(
      simulate(
        ["2027-01-02", "2027-01-03", "2027-01-04", "2027-01-09", "2027-01-10", "2027-01-11"].map(
          (day) => at(day, deadline)
        )
      )
    ).toEqual([[], ["deadline_approaching"], [], [], ["deadline_due"], []]);
  });

  it("announces a near deadline at the next run, and only the day itself on the day", () => {
    expect(simulate([at("2027-01-07", "2027-01-10"), at("2027-01-10", "2027-01-10")])).toEqual([
      ["deadline_approaching"],
      ["deadline_due"]
    ]);
    expect(simulate([at("2027-01-10", "2027-01-10"), at("2027-01-11", "2027-01-10")])).toEqual([
      ["deadline_due"],
      []
    ]);
  });

  it("starts again for a moved deadline and stops for a closed item", () => {
    expect(
      simulate([
        at("2027-01-03", "2027-01-10"),
        at("2027-01-04", "2027-02-10"),
        at("2027-02-03", "2027-02-10"),
        at("2027-02-10", null)
      ])
    ).toEqual([["deadline_approaching"], [], ["deadline_approaching"], []]);
  });

  it("words the line for the day and links to the item", () => {
    const line = (day: string) => dueReminders(facts([at(day, "2027-01-03").vehicle]), day)[0];
    expect(line("2026-12-28")?.text).toBe("Replace the wiper · deadline 3 Jan 2027");
    expect(line("2027-01-03")?.text).toBe("Replace the wiper · deadline today, 3 Jan 2027");
    expect(line("2027-01-05")?.text).toBe("Replace the wiper · deadline was 3 Jan 2027");
    expect(line("2027-01-03")?.path).toBe(`/maintenance?item=${uuid(50)}`);
  });
});

describe("BMW reminders", () => {
  const broken = (
    stateVersion: number,
    status: NonNullable<ReminderVehicle["bmw"]>["status"] = "reauthorization_required"
  ) =>
    vehicle({
      bmw: {
        id: uuid(70),
        status,
        stateVersion,
        tokenVersion: 3,
        since: new Date("2026-12-01T04:00:00Z")
      }
    });

  it("sends once, follows up after 3 days, then waits for a new break", () => {
    expect(
      simulate([
        { day: "2026-12-01", vehicle: broken(4) },
        { day: "2026-12-02", vehicle: broken(4) },
        { day: "2026-12-04", vehicle: broken(4) },
        { day: "2026-12-05", vehicle: broken(4) },
        { day: "2026-12-06", vehicle: vehicle() },
        { day: "2026-12-20", vehicle: broken(6) }
      ])
    ).toEqual([
      ["bmw_reauthorization"],
      [],
      ["bmw_reauthorization_followup"],
      [],
      [],
      ["bmw_reauthorization"]
    ]);
  });

  it("mentions an unfinished sign-in once and once more, in its own words", () => {
    for (const status of ["authorization_pending", "mapping_required"] as const) {
      expect(
        simulate([
          { day: "2026-12-01", vehicle: broken(4, status) },
          { day: "2026-12-02", vehicle: broken(4, status) },
          { day: "2026-12-04", vehicle: broken(4, status) },
          { day: "2026-12-09", vehicle: broken(4, status) }
        ])
      ).toEqual([["bmw_sign_in_unfinished"], [], ["bmw_sign_in_unfinished_followup"], []]);
      const [line] = dueReminders(facts([broken(4, status)]), "2026-12-01");
      expect(line).toMatchObject({ text: "BMW sign-in not finished", path: "/settings/bmw" });
    }
  });

  it("sends no follow-up when the connection recovered in time", () => {
    expect(
      simulate([
        { day: "2026-12-01", vehicle: broken(4) },
        { day: "2026-12-04", vehicle: vehicle() }
      ])
    ).toEqual([["bmw_reauthorization"], []]);
  });
});

describe("preferences", () => {
  const everything = vehicle({
    schedules: [schedule({ baselineOn: "2025-09-23" })],
    actionItems: [{ id: uuid(50), title: "Synthetic task", deadlineOn: "2026-12-26" }],
    bmw: {
      id: uuid(70),
      status: "reauthorization_required",
      stateVersion: 1,
      tokenVersion: 1,
      since: new Date("2026-12-20T10:00:00Z")
    }
  });
  const today = "2026-12-26";

  it("leaves out a type that is off", () => {
    const kinds = (off: Partial<typeof DEFAULT_REMINDER_PREFERENCES>) =>
      dueReminders(facts([everything], [], { ...DEFAULT_REMINDER_PREFERENCES, ...off }), today).map(
        ({ kind }) => kind
      );
    expect(kinds({})).toEqual(["maintenance_due", "deadline_due", "bmw_reauthorization"]);
    expect(kinds({ maintenance: false })).toEqual(["deadline_due", "bmw_reauthorization"]);
    expect(kinds({ deadlines: false })).toEqual(["maintenance_due", "bmw_reauthorization"]);
    expect(kinds({ bmw: false })).toEqual(["maintenance_due", "deadline_due"]);
  });

  it("silences what was already triggered when a type comes back on", () => {
    for (const type of ["maintenance", "deadlines", "bmw"] as const) {
      const silenced = remindersToSilence(facts([everything]), type, today);
      const only = { maintenance: false, deadlines: false, bmw: false, [type]: true };
      expect(silenced.length).toBeGreaterThan(0);
      expect(dueReminders(facts([everything], silenced, only), today)).toEqual([]);
      expect(dueReminders(facts([everything], silenced, only), "2026-12-31")).toEqual([]);
    }
  });

  it("still sends the next threshold after coming up was silenced", () => {
    const soon = vehicle({ currentKm: 59_500, schedules: [schedule()] });
    const silenced = remindersToSilence(facts([soon]), "maintenance", "2026-06-01");
    expect(silenced.map(({ kind }) => kind)).toEqual(["maintenance_approaching"]);
    const later = vehicle({ currentKm: 60_000, schedules: [schedule()] });
    expect(dueReminders(facts([later], silenced), "2026-06-20").map(({ kind }) => kind)).toEqual([
      "maintenance_due"
    ]);
  });

  it("keeps a BMW follow-up that is still ahead when the type comes back on", () => {
    const fresh = vehicle({
      bmw: { ...everything.bmw!, since: new Date("2026-12-25T10:00:00Z") }
    });
    const silenced = remindersToSilence(facts([fresh]), "bmw", today);
    expect(silenced).toMatchObject([{ kind: "bmw_reauthorization", recordedOn: "2026-12-25" }]);
    expect(dueReminders(facts([fresh], silenced), "2026-12-27")).toEqual([]);
    expect(dueReminders(facts([fresh], silenced), "2026-12-28").map(({ kind }) => kind)).toEqual([
      "bmw_reauthorization_followup"
    ]);
  });
});

describe("the daily run time", () => {
  it("starts at 08:00 in Tallinn in winter, in summer and on both changing days", () => {
    for (const [before, from, day] of [
      ["2026-12-26T05:59:59Z", "2026-12-26T06:00:00Z", "2026-12-26"],
      ["2026-07-01T04:59:59Z", "2026-07-01T05:00:00Z", "2026-07-01"],
      // Spring forward on 28 Mar 2027 and back on 31 Oct 2027.
      ["2027-03-28T04:59:59Z", "2027-03-28T05:00:00Z", "2027-03-28"],
      ["2027-10-31T05:59:59Z", "2027-10-31T06:00:00Z", "2027-10-31"]
    ] as const) {
      expect(reminderRunDay(new Date(before)), before).toBeNull();
      expect(reminderRunDay(new Date(from)), from).toBe(day);
    }
  });

  it("catches up until local midnight and never for the day before", () => {
    expect(reminderRunDay(new Date("2026-12-26T21:59:59Z"))).toBe("2026-12-26");
    expect(reminderRunDay(new Date("2026-12-26T22:00:00Z"))).toBeNull();
    expect(reminderRunDay(new Date("2026-12-27T06:00:00Z"))).toBe("2026-12-27");
  });

  it("knows whether a daily run passed between two moments", () => {
    const passed = (from: string, to: string) =>
      dailyRunPassedBetween(new Date(from), new Date(to));
    // 07:00 to 07:59 and 09:00 to 07:30 the next morning: nothing was missed.
    expect(passed("2026-12-26T05:00:00Z", "2026-12-26T05:59:00Z")).toBe(false);
    expect(passed("2026-12-26T07:00:00Z", "2026-12-27T05:30:00Z")).toBe(false);
    expect(passed("2026-12-26T05:59:00Z", "2026-12-26T06:00:00Z")).toBe(true);
    expect(passed("2026-12-26T07:00:00Z", "2026-12-27T06:30:00Z")).toBe(true);
  });
});

describe("the digest", () => {
  it("counts, names one vehicle and groups by vehicle, then type", () => {
    const first = vehicle({
      schedules: [
        schedule({ id: uuid(1), baselineOn: "2025-09-23" }),
        schedule({ id: uuid(2), catalogueKey: null, customName: "Haldex\nservice", baselineKm: 0 })
      ],
      actionItems: [{ id: uuid(50), title: "Synthetic task", deadlineOn: "2027-01-02" }]
    });
    const second = vehicle({
      id: uuid(200),
      model: "Synthetic i4",
      schedules: [],
      bmw: {
        id: uuid(70),
        status: "reauthorization_required",
        stateVersion: 1,
        tokenVersion: 1,
        since: new Date()
      }
    });
    const quiet = vehicle({ id: uuid(300), model: "Quiet" });
    const digest = (vehicles: ReminderVehicle[]) =>
      buildReminderDigest({ vehicles }, dueReminders(facts(vehicles), "2026-12-26"));

    expect(digest([first, quiet]).subject).toBe("MBoard: 3 reminders for Synthetic M2");
    expect(digest([second]).subject).toBe("MBoard: 1 reminder for Synthetic i4");
    expect(digest([first, second])).toEqual({
      subject: "MBoard: 4 reminders for 2 vehicles",
      vehicles: [
        {
          model: "Synthetic M2",
          groups: [
            {
              heading: "Maintenance",
              lines: [
                {
                  text: "Engine oil and filter · overdue since 23 Sept 2026",
                  path: "/maintenance"
                },
                { text: "Haldex service · overdue by 42,000 km", path: "/maintenance" }
              ]
            },
            {
              heading: "Issues and tasks",
              lines: [
                {
                  text: "Synthetic task · deadline 2 Jan 2027",
                  path: `/maintenance?item=${uuid(50)}`
                }
              ]
            }
          ]
        },
        {
          model: "Synthetic i4",
          groups: [
            {
              heading: "BMW CarData",
              lines: [{ text: "BMW connection needs you to sign in again", path: "/settings/bmw" }]
            }
          ]
        }
      ]
    });
    expect(digest([quiet])).toEqual({
      subject: "MBoard: nothing to remind you about today",
      vehicles: []
    });
  });
});
