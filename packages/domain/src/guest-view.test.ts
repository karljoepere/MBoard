import { describe, expect, it } from "vitest";

import type { AttachmentRecord } from "./attachments";
import type { StatisticsExpense } from "./expense-statistics";
import { DEFAULT_GUEST_SCOPE, GUEST_SCOPE_KEYS, type GuestScope } from "./guest-links";
import {
  buildGuestView,
  guestCost,
  guestDocumentAllowed,
  guestSpending,
  type GuestSnapshot
} from "./guest-view";
import type { ExpenseRecord } from "./maintenance";
import { EMPTY_MODIFICATION_POINT, type ModificationRecord } from "./modifications";
import type { TireSetRecord } from "./tires";

const every = (value: boolean) =>
  Object.fromEntries(GUEST_SCOPE_KEYS.map((key) => [key, value])) as GuestScope;
const only = (...keys: Array<keyof GuestScope>): GuestScope => ({
  ...every(false),
  ...Object.fromEntries(keys.map((key) => [key, true]))
});

const at = new Date("2026-01-01T10:00:00Z");
const scope = { ownerId: "OWNERID", vehicleId: "VEHICLEID" };
const stamps = { createdAt: at, updatedAt: at };

let sequence = 0;
function expense(overrides: Partial<ExpenseRecord> = {}): ExpenseRecord {
  sequence += 1;
  return {
    ...scope,
    ...stamps,
    id: `expense-${sequence}`,
    occurredOn: "2026-02-01",
    occurredOnLatest: null,
    category: "maintenance",
    amountCents: 10_000,
    amountPrecision: "exact",
    description: "EXPENSETEXT",
    eventId: null,
    tireSetId: null,
    modificationId: null,
    source: "app",
    sourceReference: null,
    ...overrides
  };
}

function spent(overrides: Partial<StatisticsExpense> = {}): StatisticsExpense {
  return { ...expense(), refuelId: null, eventOwnershipScope: null, ...overrides };
}

function file(id: string, links: AttachmentRecord["links"]): AttachmentRecord {
  return {
    ...scope,
    id,
    storageKey: `STORAGEKEY-${id}`,
    displayName: `${id}.pdf`,
    mediaType: "application/pdf",
    kind: "document",
    byteSize: 1,
    sha256: "SHA",
    createdAt: at,
    links
  };
}

function modification(overrides: Partial<ModificationRecord> = {}): ModificationRecord {
  return {
    ...scope,
    ...stamps,
    id: "mod-1",
    name: "Exhaust",
    category: "exhaust",
    brand: "Brand",
    partNumber: "P1",
    url: "https://shop.invalid/PRIVATEURL",
    notes: "Mod notes",
    status: "installed",
    fittedBeforeOwnership: false,
    installed: { ...EMPTY_MODIFICATION_POINT },
    removed: { ...EMPTY_MODIFICATION_POINT },
    originalPartKept: true,
    customFields: [{ label: "CUSTOMFIELD", value: "x" }],
    ...overrides
  };
}

function tireSet(overrides: Partial<TireSetRecord> = {}): TireSetRecord {
  const size = { widthMm: 245, aspectRatio: 35, rimDiameterIn: 19, marking: null };
  return {
    ...scope,
    ...stamps,
    id: "tires-1",
    brand: "Synthetic",
    model: "Summer",
    type: "summer",
    front: size,
    rear: { ...size, widthMm: 265 },
    wheelSetId: "wheels-1",
    distanceBefore: { kind: "new", km: null } as TireSetRecord["distanceBefore"],
    notes: "TIRENOTES",
    archivedAt: null,
    ...overrides
  };
}

const snapshot: GuestSnapshot = {
  today: "2026-12-11",
  vehicle: {
    model: "Synthetic M2",
    chassis: "F87",
    modelYear: 2020,
    engine: null,
    vin: "WBSGUEST000000001",
    acquiredOn: "2024-07-08"
  },
  odometer: { km: 84_225, measuredAt: new Date("2026-12-04T23:30:00Z") },
  facts: [
    { key: "engine", value: "S55" },
    { key: "paint", value: "Long Beach Blue" }
  ].map((fact, index) => ({
    ...scope,
    ...stamps,
    id: `fact-${index}`,
    label: null,
    code: null,
    sourceText: null,
    source: "owner",
    ...fact
  })) as unknown as GuestSnapshot["facts"],
  options: [
    { ...scope, ...stamps, id: "option", code: "0S1N", nameOverride: null, source: "owner" }
  ],
  imageAttachmentId: "image-1",
  imageIsOwn: false,
  wheelSets: [],
  tireSets: [tireSet(), tireSet({ id: "tires-2", model: "Winter", archivedAt: at })],
  tirePeriods: [
    {
      ...scope,
      ...stamps,
      id: "period",
      tireSetId: "tires-1",
      wheelSetId: "wheels-1",
      start: { on: "2026-04-01", precision: "exact", km: 80_000, kmPrecision: "approximate" },
      end: null
    }
  ],
  tireSetExpenses: [expense({ tireSetId: "tires-1", category: "wheels_tires" })],
  events: [
    {
      ...scope,
      ...stamps,
      id: "event-1",
      ownershipScope: "owner",
      occurredOn: "2026-02-01",
      occurredOnLatest: "2026-02-28",
      odometerKm: 80_000,
      odometerPrecision: "approximate",
      performer: "Synthetic Garage",
      notes: "Event notes",
      coverage: "warranty",
      source: "invoice",
      sourceReference: "SOURCEREFERENCE",
      workItems: [
        { description: "Oil service", performed: true },
        { description: "Filter", performed: false }
      ] as GuestSnapshot["events"][number]["workItems"],
      expenses: [
        expense({ amountPrecision: "approximate" }),
        expense({ category: "insurance", amountCents: 77_777 })
      ]
    },
    {
      ...scope,
      ...stamps,
      id: "event-2",
      ownershipScope: "previous_owner",
      occurredOn: "2021-01-01",
      occurredOnLatest: "2021-12-31",
      odometerKm: null,
      odometerPrecision: null,
      performer: null,
      notes: null,
      coverage: "none",
      source: "app",
      sourceReference: null,
      workItems: [{ description: "Earlier job", performed: true }] as never,
      expenses: []
    }
  ],
  schedules: [
    {
      ...scope,
      ...stamps,
      id: "schedule-1",
      type: { kind: "catalogue", key: "engine_oil_filter" },
      active: true,
      intervalKm: 10_000,
      intervalMonths: null,
      baselineKm: 80_000,
      baselineOn: null,
      notes: "SCHEDULENOTES"
    },
    {
      ...scope,
      ...stamps,
      id: "schedule-2",
      type: { kind: "catalogue", key: "brake_fluid" },
      active: false,
      intervalKm: null,
      intervalMonths: 24,
      baselineKm: null,
      baselineOn: null,
      notes: null
    }
  ] as unknown as GuestSnapshot["schedules"],
  scheduleWorkItems: [],
  actionItems: (["open", "in_progress", "completed"] as const).map((status) => ({
    ...scope,
    ...stamps,
    id: status,
    kind: "issue",
    title: `Item ${status}`,
    status,
    priority: "medium",
    deadlineOn: "2027-01-01",
    estimatedCostCents: 123_456,
    notes: "Item description",
    resolvedByEventId: null,
    completedAt: null
  })),
  modifications: [
    modification(),
    modification({ id: "mod-2", name: "Old intake", status: "removed" }),
    modification({ id: "mod-3", name: "Wing", fittedBeforeOwnership: true })
  ],
  modificationExpenses: [expense({ modificationId: "mod-1", amountCents: null })],
  expenses: [spent(), spent({ category: "fuel", amountCents: 77_777 })],
  attachments: [
    file("event-file", [{ kind: "service_event", id: "event-1" }]),
    file("expense-file", [{ kind: "expense", id: "expense-1" }]),
    file("mod-file", [{ kind: "modification", id: "mod-1" }]),
    file("tire-file", [{ kind: "tire_set", id: "tires-1" }]),
    file("sheet", [{ kind: "factory_specification", id: "VEHICLEID" }]),
    file("image-1", [{ kind: "vehicle_image", id: "VEHICLEID" }])
  ],
  albums: [
    {
      name: "Track",
      photos: [
        {
          ...scope,
          ...stamps,
          id: "photo-1",
          storageKey: "STORAGEKEY-full",
          thumbnailStorageKey: "STORAGEKEY-thumb",
          byteSize: 1,
          thumbnailByteSize: 1,
          sha256: "SHA",
          width: 2560,
          height: 1707,
          thumbnailWidth: 480,
          thumbnailHeight: 320,
          caption: "A lap",
          takenLocal: "2025-07-12 14:03:22",
          place: { name: "Tartu", countryCode: "EE" },
          albumIds: ["album-1"]
        }
      ]
    },
    { name: "Empty", photos: [] }
  ]
};

const expiresAt = new Date("2026-12-18T12:00:00Z");
const view = (choices: GuestScope) => buildGuestView(snapshot, choices, expiresAt);

describe("buildGuestView", () => {
  it("shows only the summary when a link includes nothing", () => {
    expect(buildGuestView({ ...snapshot, albums: [] }, every(false), expiresAt)).toEqual({
      expiresAt,
      summary: {
        model: "Synthetic M2",
        facts: ["F87", "2020", "S55", "Long Beach Blue"],
        // The Tallinn date of the reading.
        odometer: { km: 84_225, on: "2026-12-05" },
        tires: "Synthetic Summer",
        imageId: "image-1"
      }
    });
  });

  it("leaves unknown parts of the summary out", () => {
    const { summary } = buildGuestView(
      {
        ...snapshot,
        vehicle: { ...snapshot.vehicle, chassis: null, modelYear: null },
        facts: [],
        odometer: null,
        tirePeriods: [],
        imageAttachmentId: null
      },
      every(true),
      expiresAt
    );
    expect(summary).toEqual({
      model: "Synthetic M2",
      facts: [],
      odometer: null,
      tires: null,
      vin: "WBSGUEST000000001",
      imageId: null
    });
  });

  it("has each section and field only when its choice is on", () => {
    const sections = {
      history: "history",
      maintenance: "maintenance",
      modifications: "modifications",
      wheelsTires: "wheelsTires",
      factory: "factory"
    } as const;
    for (const key of Object.keys(sections) as Array<keyof typeof sections>) {
      const built = view(only(key));
      expect(Object.keys(built).sort()).toEqual(["albums", "expiresAt", "summary", key].sort());
    }
    expect(view(only("costs"))).toHaveProperty("spending");
    expect(view(only("vin")).summary.vin).toBe("WBSGUEST000000001");
    const text = JSON.stringify(view({ ...every(true), vin: false }));
    expect(text).not.toContain("WBSGUEST000000001");
  });

  it("has costs, documents and places only when they're on", () => {
    const without = JSON.stringify(view(DEFAULT_GUEST_SCOPE));
    for (const text of ['"cost"', '"documents"', '"place"', "Tartu", ".pdf", "spending"])
      expect(without).not.toContain(text);
    const costs = view({ ...DEFAULT_GUEST_SCOPE, costs: true });
    expect(costs.history?.events[0]?.cost).toEqual({
      cents: 10_000,
      approximate: true,
      unknownCount: 0
    });
    expect(costs.history?.previousOwners[0]?.cost).toBeNull();
    expect(costs.wheelsTires?.sets.map(({ cost }) => cost?.cents ?? null)).toEqual([10_000, null]);
    expect(
      Object.fromEntries(costs.modifications?.installed.map(({ name, cost }) => [name, cost]) ?? [])
    ).toEqual({
      Exhaust: { kind: "recorded", cost: { cents: null, approximate: false, unknownCount: 1 } },
      Wing: { kind: "came_with_car" }
    });
    const documents = view({ ...DEFAULT_GUEST_SCOPE, documents: true });
    expect(documents.history?.events[0]?.documents).toEqual([
      { id: "event-file", name: "event-file.pdf", kind: "document" }
    ]);
    expect(documents.factory?.documents?.map(({ id }) => id)).toEqual(["sheet"]);
    expect(JSON.stringify(documents)).not.toContain("expense-file");
    expect(view(only("photoPlaces")).albums?.[0]?.photos[0]?.place).toBe("Tartu, Estonia");
  });

  it("orders and groups like the owner's pages", () => {
    const built = view(every(true));
    expect(built.history?.events).toHaveLength(1);
    expect(built.history?.previousOwners[0]?.workItems).toEqual([
      { description: "Earlier job", performed: true }
    ]);
    expect(built.maintenance?.services).toHaveLength(1);
    expect(built.maintenance?.services[0]?.evaluation).toMatchObject({
      status: "ok",
      distance: { state: "known", nextDueKm: 90_000, remainingKm: 5_775 }
    });
    expect(built.maintenance?.items.map(({ title, inProgress }) => [title, inProgress])).toEqual(
      expect.arrayContaining([
        ["Item open", false],
        ["Item in_progress", true]
      ])
    );
    expect(built.maintenance?.items).toHaveLength(2);
    // Issues come before tasks; each group keeps the priority order.
    const items = (kind: "issue" | "task", priority: "high" | "medium" | "low", title: string) => ({
      ...snapshot.actionItems[0]!,
      id: title,
      kind,
      priority,
      status: "open" as const,
      title
    });
    const mixed = buildGuestView(
      {
        ...snapshot,
        actionItems: [
          items("task", "high", "Task high"),
          items("issue", "low", "Issue low"),
          items("task", "low", "Task low"),
          items("issue", "high", "Issue high")
        ]
      },
      every(true),
      expiresAt
    );
    expect(mixed.maintenance?.items.map(({ title }) => title)).toEqual([
      "Issue high",
      "Issue low",
      "Task high",
      "Task low"
    ]);
    expect(built.modifications?.removed.map(({ name }) => name)).toEqual(["Old intake"]);
    expect(built.wheelsTires?.sets.map(({ name, status }) => [name, status])).toEqual([
      ["Synthetic Summer", "on_car"],
      ["Synthetic Winter", "archived"]
    ]);
    expect(built.wheelsTires?.sets[0]?.distance).toEqual({ state: "approximate", km: 4_225 });
    // An album without photos isn't shown.
    expect(built.albums?.map(({ name }) => name)).toEqual(["Track"]);
  });

  it("never carries identifiers, storage keys or fields the page doesn't show", () => {
    const text = JSON.stringify(view(every(true)));
    for (const marker of [
      "OWNERID",
      "VEHICLEID",
      "STORAGEKEY",
      "SHA",
      "SOURCEREFERENCE",
      "SCHEDULENOTES",
      "TIRENOTES",
      "EXPENSETEXT",
      "PRIVATEURL",
      "CUSTOMFIELD",
      "77777",
      "123456",
      "2027-01-01"
    ])
      expect(text).not.toContain(marker);
    // The acquisition date only as the start of "Spent on the car".
    expect(text.split("2024-07-08")).toHaveLength(2);
    expect(JSON.stringify(view({ ...every(true), costs: false }))).not.toContain("2024-07-08");
  });
});

describe("guestCost", () => {
  it("is nothing without expenses, unknown without an amount, and never zero", () => {
    expect(guestCost([])).toBeNull();
    expect(guestCost([expense({ category: "fuel" })])).toBeNull();
    expect(guestCost([expense({ amountCents: null })])).toEqual({
      cents: null,
      approximate: false,
      unknownCount: 1
    });
    expect(guestCost([expense(), expense({ amountCents: null })])).toEqual({
      cents: 10_000,
      approximate: false,
      unknownCount: 1
    });
  });
});

describe("guestSpending", () => {
  it("leaves fuel, insurance, taxes and previous owners' work out", () => {
    const spending = guestSpending(
      [
        spent({ category: "maintenance", amountCents: 10_000 }),
        spent({ category: "repairs", amountCents: 20_000, amountPrecision: "approximate" }),
        spent({ category: "detailing", amountCents: null }),
        spent({ category: "fuel" }),
        spent({ category: "insurance" }),
        spent({ category: "taxes_fees" })
      ],
      "2024-07-08"
    );
    expect(spending.since).toBe("2024-07-08");
    expect(spending.total).toEqual({ cents: 30_000, approximate: true, unknownCount: 1 });
    expect(
      Object.fromEntries(spending.categories.map(({ category, cost }) => [category, cost.cents]))
    ).toEqual({ maintenance: 10_000, repairs: 20_000, detailing: null });
  });

  it("has no total without visible expenses", () => {
    expect(guestSpending([spent({ category: "fuel" })], null)).toEqual({
      since: null,
      total: null,
      categories: []
    });
  });
});

describe("guestDocumentAllowed", () => {
  it("needs documents and the section of a record the file is attached to", () => {
    const links = [
      { kind: "expense" as const, id: "1" },
      { kind: "service_event" as const, id: "2" }
    ];
    expect(guestDocumentAllowed(links, every(true))).toBe(true);
    expect(guestDocumentAllowed(links, { ...every(true), documents: false })).toBe(false);
    expect(guestDocumentAllowed(links, { ...every(true), history: false })).toBe(false);
    for (const kind of ["expense", "action_item", "vehicle_image"] as const)
      expect(guestDocumentAllowed([{ kind, id: "1" }], every(true))).toBe(false);
    expect(guestDocumentAllowed([], every(true))).toBe(false);
  });
});
