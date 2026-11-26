import { describe, expect, it } from "vitest";

import type { OverviewSnapshot } from "./index";

describe("overview contract", () => {
  it("keeps unavailable measurements distinct from zero", () => {
    const snapshot = {
      actionItems: [],
      events: [],
      fuelLiters: null,
      odometerKm: null,
      rangeKm: null,
      vehicle: {
        chassis: "F00",
        engine: null,
        id: "fictional",
        model: "Fictional demo vehicle",
        year: 2026
      }
    } satisfies OverviewSnapshot;

    expect(snapshot.fuelLiters).toBeNull();
    expect(snapshot.odometerKm).not.toBe(0);
  });
});
