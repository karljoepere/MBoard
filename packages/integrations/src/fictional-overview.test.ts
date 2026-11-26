import { describe, expect, it } from "vitest";

import { FictionalOverviewProvider } from "./index";

describe("fictional overview provider", () => {
  const provider = new FictionalOverviewProvider();

  it("does not expose data for an unknown vehicle id", async () => {
    await expect(provider.getOverview("unknown-vehicle")).resolves.toBeNull();
  });

  it("marks every measurement as fictional demo data", async () => {
    const overview = await provider.getOverview("demo-m-car");

    expect(overview?.odometerKm?.provenance).toBe("fictional-demo");
    expect(overview?.fuelLiters?.provenance).toBe("fictional-demo");
    expect(overview?.rangeKm?.provenance).toBe("fictional-demo");
    expect(overview?.vehicle.engine).toBeNull();
  });

  it("returns isolated snapshots so consumer mutation cannot leak across requests", async () => {
    const first = await provider.getOverview("demo-m-car");
    const second = await provider.getOverview("demo-m-car");

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first).not.toBe(second);
    expect(first?.events).not.toBe(second?.events);

    if (!first || !second || !first.events[0]) {
      throw new Error("Expected the fictional provider to return its isolated event fixture.");
    }

    const mutableFirstEvent = first.events[0] as { title: string };
    mutableFirstEvent.title = "Consumer mutation";

    expect(second.events[0]?.title).toBe("Example oil service");
  });
});
