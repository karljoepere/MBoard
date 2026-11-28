import { describe, expect, it } from "vitest";

import { odometerProvenanceLabel } from "./odometer-provenance";

describe("odometer provenance labels", () => {
  it("preserves canonical manual and BMW provenance", () => {
    expect(odometerProvenanceLabel("manual")).toBe("Manual");
    expect(odometerProvenanceLabel("bmw")).toBe("BMW");
  });
});
