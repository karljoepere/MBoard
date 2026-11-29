import { describe, expect, it } from "vitest";

import { VIN_LOCKED_MESSAGE, VinPolicyError, decideVinChange } from "./vehicle-service";

const verified = "WBAVXNLK000000001";
const other = "WBAVXNLK000000002";

describe("VIN policy", () => {
  it("allows unchanged VINs regardless of case, whitespace or link state", () => {
    for (const hasPersonalBmwLink of [true, false])
      expect(
        decideVinChange({
          currentVin: verified,
          requestedVin: ` ${verified.toLowerCase()} `,
          hasPersonalBmwLink,
          confirmVinCorrection: false
        })
      ).toBe("unchanged");
    expect(
      decideVinChange({
        currentVin: null,
        requestedVin: "",
        hasPersonalBmwLink: false,
        confirmVinCorrection: false
      })
    ).toBe("unchanged");
  });

  it("locks a BMW-verified VIN even when the correction is confirmed or the VIN is cleared", () => {
    for (const requestedVin of [other, null])
      for (const confirmVinCorrection of [true, false])
        expect(
          decideVinChange({
            currentVin: verified,
            requestedVin,
            hasPersonalBmwLink: true,
            confirmVinCorrection
          })
        ).toBe("locked");
  });

  it("sets a missing VIN without confirmation", () => {
    expect(
      decideVinChange({
        currentVin: null,
        requestedVin: other,
        hasPersonalBmwLink: false,
        confirmVinCorrection: false
      })
    ).toBe("set");
  });

  it("requires explicit confirmation to change or clear an unverified VIN", () => {
    for (const requestedVin of [other, null]) {
      expect(
        decideVinChange({
          currentVin: verified,
          requestedVin,
          hasPersonalBmwLink: false,
          confirmVinCorrection: false
        })
      ).toBe("confirmation_required");
      expect(
        decideVinChange({
          currentVin: verified,
          requestedVin,
          hasPersonalBmwLink: false,
          confirmVinCorrection: true
        })
      ).toBe("corrected");
    }
  });

  it("carries the approved user-facing lock message", () => {
    expect(new VinPolicyError("locked").message).toBe(VIN_LOCKED_MESSAGE);
    expect(VIN_LOCKED_MESSAGE).toBe(
      "This VIN was verified by BMW. To track a different car, add it as a new vehicle."
    );
    expect(new VinPolicyError("confirmation_required").decision).toBe("confirmation_required");
  });
});
