import type { OverviewProvider, OverviewSnapshot } from "@mboard/domain";

const demoSnapshot = {
  actionItems: [
    {
      id: "demo-action-inspection",
      status: "open",
      title: "Example inspection",
      type: "task"
    }
  ],
  events: [
    {
      id: "demo-service",
      occurredOn: "2025-10-10",
      title: "Example oil service",
      type: "maintenance"
    }
  ],
  fuelLiters: {
    measuredAt: "2026-01-10T10:00:00Z",
    provenance: "fictional-demo",
    value: 31
  },
  odometerKm: {
    measuredAt: "2026-01-10T10:00:00Z",
    provenance: "fictional-demo",
    value: 64000
  },
  rangeKm: {
    measuredAt: "2026-01-10T10:00:00Z",
    provenance: "fictional-demo",
    value: 250
  },
  vehicle: {
    chassis: "F87",
    engine: null,
    id: "demo-m-car",
    model: "Demo BMW M2",
    year: 2020
  }
} as const satisfies OverviewSnapshot;

export class FictionalOverviewProvider implements OverviewProvider {
  async getOverview(vehicleId: string): Promise<OverviewSnapshot | null> {
    if (vehicleId !== demoSnapshot.vehicle.id) {
      return null;
    }

    return structuredClone(demoSnapshot);
  }
}

export * from "./bmw-provider";
export * from "./bmw-mqtt";
export * from "./credential-crypto";
export * from "./descriptor-registry";
