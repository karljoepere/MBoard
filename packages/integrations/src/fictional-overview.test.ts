import { describe, expect, it } from "vitest";

import { FictionalOverviewProvider } from "./index";

describe("fictional overview provider", () => {
  const provider = new FictionalOverviewProvider();

  it("returns only the explicit fictional demo vehicle", async () => {
    await expect(provider.getOverview("demo-m-car")).resolves.toMatchObject({
      vehicle: { id: "demo-m-car" }
    });
    await expect(provider.getOverview("unknown-vehicle")).resolves.toBeNull();
  });

  it("marks every measurement as fictional demo data", async () => {
    const overview = await provider.getOverview("demo-m-car");

    expect(overview?.odometerKm?.provenance).toBe("fictional-demo");
    expect(overview?.fuelLiters?.provenance).toBe("fictional-demo");
    expect(overview?.rangeKm?.provenance).toBe("fictional-demo");
  });
});
