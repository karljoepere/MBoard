import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_GUEST_LINK_EXPIRY_DAYS,
  DEFAULT_GUEST_SCOPE,
  GUEST_LINK_EXPIRY_DAYS,
  GUEST_SCOPE_KEYS,
  GuestLinkService,
  guestLinkExpiry,
  guestLinkIncludes,
  guestLinkStatus,
  normalizeGuestLinkName,
  type GuestLinkRepositoryPort,
  type GuestScope
} from "./guest-links";

const none = Object.fromEntries(GUEST_SCOPE_KEYS.map((key) => [key, false])) as GuestScope;
const now = new Date("2026-12-11T12:00:00Z");

describe("guest link choices", () => {
  it("has the owner's defaults: a buyer's view with the sensitive extras off", () => {
    expect(DEFAULT_GUEST_SCOPE).toEqual({
      vin: true,
      history: true,
      maintenance: true,
      modifications: true,
      wheelsTires: true,
      factory: true,
      costs: false,
      documents: false,
      photoPlaces: false
    });
  });

  it("expires after 1, 7 (default) or 30 days", () => {
    expect(GUEST_LINK_EXPIRY_DAYS).toEqual([1, 7, 30]);
    expect(DEFAULT_GUEST_LINK_EXPIRY_DAYS).toBe(7);
    expect(guestLinkExpiry(now, 1).toISOString()).toBe("2026-12-12T12:00:00.000Z");
    expect(guestLinkExpiry(now, 30).toISOString()).toBe("2027-01-10T12:00:00.000Z");
  });

  it("trims names and refuses empty, long and control characters", () => {
    expect(normalizeGuestLinkName("  Buyer – Martin ")).toBe("Buyer – Martin");
    expect(normalizeGuestLinkName("x".repeat(60))).toBe("x".repeat(60));
    for (const name of ["", "   ", "x".repeat(61), "a\nb", "a\u0000b", "a\u0085b"])
      expect(normalizeGuestLinkName(name)).toBeNull();
  });
});

describe("guestLinkIncludes", () => {
  it("lists what a link includes on one line", () => {
    expect(guestLinkIncludes(DEFAULT_GUEST_SCOPE, 0)).toBe(
      "VIN, history, maintenance, mods, tires, factory spec"
    );
    expect(guestLinkIncludes({ ...DEFAULT_GUEST_SCOPE, costs: true }, 2)).toBe(
      "VIN, history, maintenance, mods, tires, factory spec · costs · 2 albums"
    );
    expect(guestLinkIncludes({ ...none, documents: true, photoPlaces: true }, 1)).toBe(
      "documents · 1 album · photo places"
    );
    // Places mean nothing without an album.
    expect(guestLinkIncludes({ ...none, photoPlaces: true }, 0)).toBe("Car summary only");
    expect(guestLinkIncludes(none, 0)).toBe("Car summary only");
  });
});

describe("guestLinkStatus", () => {
  const link = { expiresAt: new Date("2026-12-12T12:00:00Z"), revokedAt: null };
  it("names why a link doesn't open", () => {
    expect(guestLinkStatus({ ...link, vehicleArchived: false }, now)).toBe("active");
    expect(guestLinkStatus({ ...link, vehicleArchived: true }, now)).toBe("paused");
    expect(guestLinkStatus({ ...link, expiresAt: now, vehicleArchived: true }, now)).toBe(
      "expired"
    );
    expect(guestLinkStatus({ ...link, revokedAt: now, vehicleArchived: false }, now)).toBe(
      "revoked"
    );
  });
});

describe("GuestLinkService.create", () => {
  const principal = { userId: "owner", role: "member" as const, email: "o@example.invalid" };
  it("passes a clean link to the repository and refuses a bad name before it", async () => {
    const create = vi.fn(async () => ({ ok: true as const, value: { id: "1", secret: "s" } }));
    const service = new GuestLinkService(
      { create } as unknown as GuestLinkRepositoryPort,
      () => now
    );
    const input = {
      name: " Buyer ",
      vehicleId: "car",
      expiresInDays: 7 as const,
      scope: DEFAULT_GUEST_SCOPE,
      albumIds: ["a", "b", "a"]
    };
    const expiresAt = new Date("2026-12-18T12:00:00Z");
    expect(await service.create(principal, input)).toEqual({
      ok: true,
      value: { id: "1", secret: "s", expiresAt }
    });
    expect(create).toHaveBeenCalledWith("owner", {
      name: "Buyer",
      vehicleId: "car",
      scope: DEFAULT_GUEST_SCOPE,
      albumIds: ["a", "b"],
      createdAt: now,
      expiresAt
    });
    expect(await service.create(principal, { ...input, name: " " })).toEqual({
      ok: false,
      error: "invalid_name"
    });
    expect(create).toHaveBeenCalledTimes(1);
  });
});
