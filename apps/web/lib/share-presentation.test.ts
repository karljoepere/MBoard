import type { GuestView } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import { guestPagePolicy } from "./guest-page-rules";
import {
  GUEST_SCOPE_OPTIONS,
  guestCostText,
  guestLinkStatusText,
  guestLinkViewsText,
  guestModificationDetail,
  guestSections,
  guestWheelsLine
} from "./share-presentation";

const now = new Date("2026-12-11T12:00:00Z");

describe("the Sharing list", () => {
  it("words the status", () => {
    const expiresAt = "2026-12-18T22:30:00Z";
    // 00:30 on the 19th in Tallinn.
    expect(guestLinkStatusText("active", expiresAt)).toBe("Active · expires 19 Dec 2026");
    expect(guestLinkStatusText("expired", expiresAt)).toBe("Expired");
    expect(guestLinkStatusText("revoked", expiresAt)).toBe("Revoked");
    expect(guestLinkStatusText("paused", expiresAt)).toMatch(/archived/);
  });

  it("counts views", () => {
    const lastViewedAt = "2026-12-11T10:00:00Z";
    expect(guestLinkViewsText({ viewCount: 0, lastViewedAt: null }, now)).toBe("Not opened yet");
    expect(guestLinkViewsText({ viewCount: 1, lastViewedAt }, now)).toBe(
      "Opened once · last 2 h ago"
    );
    expect(guestLinkViewsText({ viewCount: 3, lastViewedAt }, now)).toBe(
      "Opened 3 times · last 2 h ago"
    );
  });

  it("warns about documents and says what costs leave out", () => {
    const option = (key: string) => GUEST_SCOPE_OPTIONS.find((entry) => entry.key === key);
    expect(GUEST_SCOPE_OPTIONS).toHaveLength(9);
    expect(option("costs")?.hint).toBe("(never the purchase price)");
    expect(option("documents")?.warning).toBe("May show your name, address or personal ID code.");
  });
});

describe("the guest page's text", () => {
  it("never shows an unknown amount as zero", () => {
    expect(guestCostText({ cents: null, approximate: false, unknownCount: 2 })).toBe("Unknown");
    expect(guestCostText({ cents: 25_000, approximate: true, unknownCount: 1 })).toBe(
      "≈€250.00 · 1 amount unknown, not included"
    );
  });

  it("describes wheels and modifications with what is known", () => {
    const spec = (widthIn: number | null) => ({
      diameterIn: 18,
      widthIn,
      offsetMm: null,
      spacerMm: 0
    });
    expect(guestWheelsLine(null)).toBe("Not mounted on wheels");
    expect(guestWheelsLine({ brand: "Apex", model: null, front: spec(9.5), rear: spec(9.5) })).toBe(
      "Apex · 18×9.5"
    );
    expect(guestWheelsLine({ brand: null, model: null, front: spec(9.5), rear: spec(10) })).toBe(
      "Wheels · front 18×9.5, rear 18×10"
    );
    expect(guestModificationDetail({ brand: null, partNumber: "P1" }, "Exhaust")).toBe(
      "Exhaust · Part no. P1"
    );
  });

  it("links only to sections that are there, in order", () => {
    const view = { summary: {}, factory: {}, history: {}, albums: [] } as unknown as GuestView;
    expect(guestSections(view)).toEqual(["history", "factory", "photos"]);
  });
});

describe("the guest page's content security policy", () => {
  it("allows only MBoard itself and the request's own scripts", () => {
    const policy = guestPagePolicy("abc", false);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'nonce-abc' 'strict-dynamic';");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toMatch(/https?:|\*|unsafe-eval|ws:/);
    expect(guestPagePolicy("abc", true)).toContain("'unsafe-eval'");
  });
});
