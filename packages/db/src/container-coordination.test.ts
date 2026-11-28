import { describe, expect, it } from "vitest";

import { containerUncertaintyUpdate } from "./container-coordination";

describe("container uncertainty coordination", () => {
  it.each(["invalid_response", "provider_unavailable", "local_quota_exhausted", "rate_limited"])(
    "preserves reconciliation uncertainty when inspection fails with %s",
    (errorCode) => {
      expect(
        containerUncertaintyUpdate({ errorCode, reconcileOnly: true, inspectionCompleted: false })
      ).toBeUndefined();
    }
  );

  it("clears reconciliation uncertainty only after a complete incompatible inspection", () => {
    expect(
      containerUncertaintyUpdate({
        errorCode: "container_required",
        reconcileOnly: true,
        inspectionCompleted: true
      })
    ).toBeNull();
    expect(
      containerUncertaintyUpdate({
        errorCode: "container_required",
        reconcileOnly: true,
        inspectionCompleted: false
      })
    ).toBeUndefined();
  });

  it("retains newly uncertain POST outcomes", () => {
    expect(
      containerUncertaintyUpdate({
        errorCode: "container_creation_uncertain",
        reconcileOnly: false,
        inspectionCompleted: true
      })
    ).toBe("container_creation_uncertain");
  });
});
