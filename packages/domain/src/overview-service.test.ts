import { describe, expect, it, vi } from "vitest";

import type { SafeBmwConnection } from "./bmw-service";
import {
  OVERVIEW_TELEMETRY_DESCRIPTORS,
  OverviewService,
  bmwDataState,
  buildOverviewModel,
  classifyConnectionHealth,
  classifyInactiveReason,
  deriveFuelPercentage,
  numericFieldState,
  statusFieldState,
  type OverviewLinkRecord,
  type OverviewReadPort,
  type OverviewTelemetryRecord,
  type TelemetryFieldState
} from "./overview-service";
import type {
  ApplicationPrincipal,
  GarageRepositoryPort,
  OdometerRepositoryPort,
  VehicleRecord
} from "./vehicle-service";

const measuredAt = new Date("2026-11-28T12:09:31.000Z");

const principal: ApplicationPrincipal = {
  userId: "owner-a",
  role: "member",
  email: "owner-a@example.invalid"
};

function vehicle(overrides: Partial<VehicleRecord> = {}): VehicleRecord {
  return {
    id: "vehicle-a",
    ownerId: "owner-a",
    registrationNumber: null,
    vin: null,
    model: "Synthetic M2",
    chassis: "F87",
    modelYear: 2020,
    engine: null,
    fuelType: null,
    preferredFuelGrade: null,
    fuelTankLiters: null,
    acquiredOn: null,
    acquisitionKm: null,
    acquisitionPriceEurCents: null,
    archivedAt: null,
    createdAt: measuredAt,
    updatedAt: measuredAt,
    ...overrides
  };
}

function link(overrides: Partial<OverviewLinkRecord> = {}): OverviewLinkRecord {
  return {
    providerMode: "personal",
    linkEnabled: true,
    connectionStatus: "ready",
    streamStatus: "subscribed",
    leaseActive: true,
    streamed: true,
    lastDataReceivedAt: measuredAt,
    historicalSince: null,
    ...overrides
  };
}

function numeric(
  descriptor: string,
  value: number,
  unit: string,
  overrides: Partial<NonNullable<OverviewTelemetryRecord["latest"]>> = {}
): OverviewTelemetryRecord {
  return {
    descriptor,
    latest: {
      value: { kind: "numeric", value },
      canonicalUnit: unit,
      measuredAt,
      source: "bmw_mqtt",
      disputed: false,
      ...overrides
    },
    availability: { state: "available", observedAt: measuredAt, sourceMeasuredAt: measuredAt }
  };
}

const available = (
  value: number
): Extract<TelemetryFieldState<number>, { state: "available" }> => ({
  state: "available",
  value,
  unit: "litres",
  measuredAt,
  provenance: "bmw"
});

describe("connection health classification", () => {
  const statuses: SafeBmwConnection["status"][] = [
    "disabled",
    "authorization_pending",
    "mapping_required",
    "ready",
    "reauthorization_required",
    "disconnected",
    "error"
  ];
  const streams: SafeBmwConnection["streamStatus"][] = [
    "stopped",
    "connecting",
    "connected",
    "subscribed",
    "backoff",
    "authorization_failed",
    "error"
  ];

  it("classifies a vehicle without any link as manual", () => {
    expect(classifyConnectionHealth(null)).toBe("none");
  });

  it("covers every personal connection and stream status with valid, expired and absent leases", () => {
    for (const connectionStatus of statuses)
      for (const streamStatus of streams)
        for (const leaseActive of [true, false]) {
          const health = classifyConnectionHealth(
            link({ connectionStatus, streamStatus, leaseActive })
          );
          if (connectionStatus === "disconnected") expect(health).toBe("disconnected");
          else if (connectionStatus !== "ready") expect(health).toBe("action_needed");
          else if (streamStatus === "authorization_failed" || streamStatus === "error")
            expect(health).toBe("action_needed");
          else if (streamStatus === "subscribed" && leaseActive) expect(health).toBe("live");
          else expect(health).toBe("connected_not_streaming");
        }
  });

  it("requires a database-valid lease for live; an expired or null lease is not live", () => {
    expect(classifyConnectionHealth(link({ leaseActive: true }))).toBe("live");
    expect(classifyConnectionHealth(link({ leaseActive: false }))).toBe("connected_not_streaming");
  });

  it("is live only for the car the stream belongs to", () => {
    expect(classifyConnectionHealth(link({ streamed: false }))).toBe("connected_not_streaming");
  });

  it("treats a disabled link as disconnected even when the connection is ready", () => {
    expect(classifyConnectionHealth(link({ linkEnabled: false }))).toBe("disconnected");
    expect(classifyConnectionHealth(link({ linkEnabled: false, connectionStatus: "error" }))).toBe(
      "disconnected"
    );
  });

  it("never classifies the snapshot-only mock as live", () => {
    expect(
      classifyConnectionHealth(
        link({ providerMode: "mock", streamStatus: "subscribed", leaseActive: true })
      )
    ).toBe("connected_not_streaming");
    expect(classifyConnectionHealth(link({ providerMode: "mock", streamStatus: "stopped" }))).toBe(
      "connected_not_streaming"
    );
    expect(
      classifyConnectionHealth(link({ providerMode: "mock", connectionStatus: "disconnected" }))
    ).toBe("disconnected");
    expect(
      classifyConnectionHealth(link({ providerMode: "mock", connectionStatus: "error" }))
    ).toBe("action_needed");
  });
});

describe("a car with or without BMW data (M12i)", () => {
  it("never receives data without a link", () => {
    expect(bmwDataState(null)).toEqual({ receivesData: false, hadLink: false });
  });

  it("answers for every health", () => {
    const expected = {
      live: true,
      connected_not_streaming: true,
      // Meant to come back, so nothing new is asked for meanwhile.
      action_needed: true,
      disconnected: false
    } as const;
    const links = [
      link(),
      link({ leaseActive: false }),
      link({ connectionStatus: "reauthorization_required" }),
      link({ streamStatus: "authorization_failed" }),
      link({ connectionStatus: "disconnected" }),
      link({ linkEnabled: false }),
      link({ providerMode: "mock", streamStatus: "stopped", leaseActive: false }),
      link({ providerMode: "mock", connectionStatus: "disconnected" })
    ];
    const seen = links.map((record) => {
      const health = classifyConnectionHealth(record);
      if (health === "none") throw new Error("A link always has a health.");
      expect(bmwDataState(record)).toEqual({ receivesData: expected[health], hadLink: true });
      return health;
    });
    expect(new Set(seen)).toEqual(new Set(Object.keys(expected)));
  });
});

describe("inactive link reason", () => {
  it("is null for every non-disconnected health", () => {
    expect(classifyInactiveReason(null)).toBeNull();
    expect(classifyInactiveReason(link())).toBeNull();
    expect(classifyInactiveReason(link({ connectionStatus: "error" }))).toBeNull();
    expect(classifyInactiveReason(link({ leaseActive: false }))).toBeNull();
  });

  it("distinguishes an owner disconnect from a link disabled by a VIN change or archive", () => {
    expect(
      classifyInactiveReason(link({ linkEnabled: false, connectionStatus: "disconnected" }))
    ).toBe("connection_disconnected");
    expect(
      classifyInactiveReason(link({ linkEnabled: true, connectionStatus: "disconnected" }))
    ).toBe("connection_disconnected");
    for (const connectionStatus of ["ready", "error", "reauthorization_required"] as const)
      expect(classifyInactiveReason(link({ linkEnabled: false, connectionStatus }))).toBe(
        "link_inactive"
      );
    expect(
      classifyInactiveReason(
        link({ providerMode: "mock", linkEnabled: false, connectionStatus: "ready" })
      )
    ).toBe("link_inactive");
  });
});

describe("fuel percentage rules", () => {
  const noReport: TelemetryFieldState<number> = { state: "no_data" };

  it("uses an available BMW-reported percentage and never also estimates", () => {
    const result = deriveFuelPercentage({
      reported: { ...available(42), unit: "percent" },
      litres: available(13),
      tankLitres: 52
    });
    expect(result).toEqual({ kind: "reported", percent: 42, measuredAt, provenance: "bmw" });
  });

  it("estimates from litres and a known tank capacity, rounded to a whole percent", () => {
    expect(
      deriveFuelPercentage({ reported: noReport, litres: available(13), tankLitres: 52 })
    ).toEqual({ kind: "estimated", percent: 25 });
    expect(
      deriveFuelPercentage({ reported: noReport, litres: available(31), tankLitres: 52 })
    ).toEqual({ kind: "estimated", percent: 60 });
  });

  it("shows nothing without a tank capacity", () => {
    expect(
      deriveFuelPercentage({ reported: noReport, litres: available(13), tankLitres: null })
    ).toEqual({ kind: "none" });
  });

  it("shows nothing when the capacity is known but litres are unknown", () => {
    for (const litres of [
      noReport,
      { state: "unavailable", observedAt: measuredAt, provenance: "bmw" },
      { state: "under_review", measuredAt, provenance: "bmw" },
      { state: "invalid", observedAt: measuredAt, provenance: "bmw" }
    ] satisfies TelemetryFieldState<number>[])
      expect(deriveFuelPercentage({ reported: noReport, litres, tankLitres: 52 })).toEqual({
        kind: "none"
      });
  });

  it("estimates zero litres as zero percent rather than unknown", () => {
    expect(
      deriveFuelPercentage({ reported: noReport, litres: available(0), tankLitres: 52 })
    ).toEqual({ kind: "estimated", percent: 0 });
  });

  it("caps estimates between 100 and 105 percent at 100", () => {
    expect(
      deriveFuelPercentage({ reported: noReport, litres: available(53), tankLitres: 52 })
    ).toEqual({ kind: "estimated", percent: 100 });
    expect(
      deriveFuelPercentage({ reported: noReport, litres: available(54.6), tankLitres: 52 })
    ).toEqual({ kind: "estimated", percent: 100 });
  });

  it("suppresses estimates above 105 percent", () => {
    expect(
      deriveFuelPercentage({ reported: noReport, litres: available(54.7), tankLitres: 52 })
    ).toEqual({ kind: "none" });
  });

  it("does not estimate when an unavailable BMW percentage exists and never returns both", () => {
    const reportedUnavailable: TelemetryFieldState<number> = {
      state: "unavailable",
      observedAt: measuredAt,
      provenance: "bmw"
    };
    const estimate = deriveFuelPercentage({
      reported: reportedUnavailable,
      litres: available(13),
      tankLitres: 52
    });
    expect(estimate.kind).toBe("estimated");
    expect(Object.keys(estimate)).toEqual(["kind", "percent"]);
  });
});

describe("telemetry field states", () => {
  const fuel = OVERVIEW_TELEMETRY_DESCRIPTORS.fuelLitres;

  it("maps an accepted latest value to available with provenance", () => {
    expect(numericFieldState("fuelLitres", numeric(fuel, 13, "litres"), "personal")).toEqual({
      state: "available",
      value: 13,
      unit: "litres",
      measuredAt,
      provenance: "bmw"
    });
  });

  it("withholds a latest value that has a same-timestamp conflict", () => {
    expect(
      numericFieldState("fuelLitres", numeric(fuel, 13, "litres", { disputed: true }), "personal")
    ).toEqual({ state: "under_review", measuredAt, provenance: "bmw" });
  });

  it("distinguishes vehicle-reported unavailable from never received", () => {
    expect(
      numericFieldState(
        "fuelPercent",
        {
          descriptor: OVERVIEW_TELEMETRY_DESCRIPTORS.fuelPercent,
          latest: null,
          availability: { state: "unavailable", observedAt: measuredAt, sourceMeasuredAt: null }
        },
        "personal"
      )
    ).toEqual({ state: "unavailable", observedAt: measuredAt, provenance: "bmw" });
    expect(numericFieldState("fuelPercent", undefined, "personal")).toEqual({
      state: "no_data"
    });
  });

  it("never presents quarantined-only reports as a value", () => {
    expect(
      numericFieldState(
        "rangeKm",
        {
          descriptor: OVERVIEW_TELEMETRY_DESCRIPTORS.rangeKm,
          latest: null,
          availability: { state: "quarantined", observedAt: measuredAt, sourceMeasuredAt: null }
        },
        "personal"
      )
    ).toEqual({ state: "invalid", observedAt: measuredAt, provenance: "bmw" });
  });

  it("keeps the last valid value when a newer report is unavailable or quarantined", () => {
    const record = numeric(fuel, 13, "litres");
    record.availability = {
      state: "quarantined",
      observedAt: new Date("2026-11-28T13:00:00Z"),
      sourceMeasuredAt: null
    };
    expect(numericFieldState("fuelLitres", record, "personal").state).toBe("available");
  });

  it("rejects unexpected units and value kinds instead of relabelling them", () => {
    expect(numericFieldState("fuelLitres", numeric(fuel, 13, "km"), "personal").state).toBe(
      "invalid"
    );
    expect(
      statusFieldState(
        numeric(OVERVIEW_TELEMETRY_DESCRIPTORS.batteryCondition, 1, "km"),
        "personal"
      ).state
    ).toBe("invalid");
  });

  it("refuses values whose stored source does not match the link's provider mode", () => {
    expect(numericFieldState("fuelLitres", numeric(fuel, 13, "litres"), "mock")).toEqual({
      state: "no_data"
    });
    expect(
      numericFieldState("fuelLitres", numeric(fuel, 31, "litres", { source: "mock" }), "mock")
    ).toMatchObject({ state: "available", provenance: "mock" });
  });
});

describe("Overview view models", () => {
  const odometer = { km: 83_978, measuredAt, provenance: "bmw" as const };

  it("builds a manual model with every telemetry field not applicable", () => {
    const model = buildOverviewModel({
      vehicle: vehicle(),
      odometer: { ...odometer, provenance: "manual" },
      snapshot: { link: null, telemetry: [] }
    });
    expect(model.mode).toBe("manual");
    expect(model.health).toBe("none");
    expect(model.connection).toBeNull();
    expect(model.telemetry.fuelLitres).toEqual({ state: "not_applicable" });
    expect(model.telemetry.rangeKm).toEqual({ state: "not_applicable" });
    expect(model.telemetry.batteryVoltage).toEqual({ state: "not_applicable" });
    expect(model.telemetry.fuelPercentage).toEqual({ kind: "none" });
  });

  it("builds a connected personal model with an estimated fuel percentage", () => {
    const model = buildOverviewModel({
      vehicle: vehicle({ fuelTankLiters: "52.00" }),
      odometer,
      snapshot: {
        link: link(),
        telemetry: [
          numeric(OVERVIEW_TELEMETRY_DESCRIPTORS.fuelLitres, 13, "litres"),
          numeric(OVERVIEW_TELEMETRY_DESCRIPTORS.rangeKm, 101, "km"),
          numeric(OVERVIEW_TELEMETRY_DESCRIPTORS.batteryVoltage, 12.26, "volts", {
            source: "bmw_rest"
          }),
          {
            descriptor: OVERVIEW_TELEMETRY_DESCRIPTORS.fuelPercent,
            latest: null,
            availability: { state: "unavailable", observedAt: measuredAt, sourceMeasuredAt: null }
          }
        ]
      }
    });
    expect(model.health).toBe("live");
    expect(model.mode).toBe("personal");
    expect(model.connection).toEqual({
      providerMode: "personal",
      lastDataReceivedAt: measuredAt,
      historicalSince: null,
      inactiveReason: null
    });
    expect(model.telemetry.fuelPercentage).toEqual({ kind: "estimated", percent: 25 });
    expect(model.telemetry.rangeKm).toMatchObject({ state: "available", value: 101 });
    expect(model.telemetry.batteryVoltage).toMatchObject({ state: "available", value: 12.26 });
    expect(model.telemetry.batteryStateOfCharge).toEqual({ state: "no_data" });
  });

  it("builds a disconnected model that keeps historical values and the disconnect time", () => {
    const since = new Date("2026-11-28T13:00:00Z");
    const model = buildOverviewModel({
      vehicle: vehicle(),
      odometer,
      snapshot: {
        link: link({
          linkEnabled: false,
          connectionStatus: "disconnected",
          streamStatus: "stopped",
          leaseActive: false,
          historicalSince: since
        }),
        telemetry: [numeric(OVERVIEW_TELEMETRY_DESCRIPTORS.fuelLitres, 13, "litres")]
      }
    });
    expect(model.health).toBe("disconnected");
    expect(model.mode).toBe("personal");
    expect(model.connection?.historicalSince).toEqual(since);
    expect(model.connection?.inactiveReason).toBe("connection_disconnected");
    expect(model.telemetry.fuelLitres).toMatchObject({
      state: "available",
      value: 13,
      measuredAt
    });
  });
});

describe("inactive link view model", () => {
  it("keeps disconnected health and history but exposes the link-inactive reason", () => {
    const since = new Date("2026-11-28T13:00:00Z");
    const model = buildOverviewModel({
      vehicle: vehicle(),
      odometer: null,
      snapshot: {
        link: link({
          linkEnabled: false,
          connectionStatus: "ready",
          streamStatus: "stopped",
          leaseActive: false,
          historicalSince: since
        }),
        telemetry: [numeric(OVERVIEW_TELEMETRY_DESCRIPTORS.rangeKm, 101, "km")]
      }
    });
    expect(model.health).toBe("disconnected");
    expect(model.connection).toEqual({
      providerMode: "personal",
      lastDataReceivedAt: measuredAt,
      historicalSince: since,
      inactiveReason: "link_inactive"
    });
    expect(model.telemetry.rangeKm).toMatchObject({ state: "available", value: 101 });
  });
});

describe("OverviewService tenant scope", () => {
  function createService(found: VehicleRecord | null) {
    const garage = {
      list: vi.fn(),
      find: vi.fn().mockResolvedValue(found),
      create: vi.fn(),
      update: vi.fn(),
      archive: vi.fn(),
      restore: vi.fn(),
      select: vi.fn(),
      selected: vi.fn().mockResolvedValue(found),
      vinLockedVehicleIds: vi.fn()
    } satisfies GarageRepositoryPort;
    const odometer = {
      addManual: vi.fn(),
      review: vi.fn(),
      history: vi.fn(),
      latestApplicable: vi.fn().mockResolvedValue(null)
    } satisfies OdometerRepositoryPort;
    const overview = {
      link: vi.fn().mockResolvedValue(null),
      read: vi.fn().mockResolvedValue({ link: null, telemetry: [] })
    } satisfies OverviewReadPort;
    return { garage, odometer, overview, service: new OverviewService(garage, odometer, overview) };
  }

  it("derives the owner from the principal for every read", async () => {
    const { garage, odometer, overview, service } = createService(vehicle());
    await service.selected(principal);
    expect(garage.selected).toHaveBeenCalledWith("owner-a");
    expect(garage.find).toHaveBeenCalledWith("owner-a", "vehicle-a");
    expect(odometer.latestApplicable).toHaveBeenCalledWith("owner-a", "vehicle-a");
    expect(overview.read).toHaveBeenCalledWith(
      "owner-a",
      "vehicle-a",
      Object.values(OVERVIEW_TELEMETRY_DESCRIPTORS)
    );
  });

  it("returns no model for unknown, foreign or archived vehicles", async () => {
    expect(await createService(null).service.forVehicle(principal, "vehicle-b")).toBeNull();
    const foreign = createService(vehicle({ ownerId: "owner-b" }));
    expect(await foreign.service.forVehicle(principal, "vehicle-a")).toBeNull();
    expect(foreign.overview.read).not.toHaveBeenCalled();
    expect(
      await createService(vehicle({ archivedAt: measuredAt })).service.forVehicle(
        principal,
        "vehicle-a"
      )
    ).toBeNull();
  });

  it("returns the empty model when no vehicle is selected", async () => {
    expect(await createService(null).service.selected(principal)).toEqual({ kind: "empty" });
  });

  it("answers whether a car gets BMW data for its owner only", async () => {
    const own = createService(vehicle({ archivedAt: new Date() }));
    expect(await own.service.bmwData(principal, "vehicle-a")).toEqual({
      receivesData: false,
      hadLink: false
    });
    expect(own.overview.link).toHaveBeenCalledWith("owner-a", "vehicle-a");
    for (const found of [null, vehicle({ ownerId: "owner-b" })]) {
      const other = createService(found);
      expect(await other.service.bmwData(principal, "vehicle-a")).toBeNull();
      expect(other.overview.link).not.toHaveBeenCalled();
    }
  });
});
