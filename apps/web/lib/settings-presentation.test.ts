import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { MEGABYTE } from "@mboard/domain";
import { imageAlphaSamples } from "@mboard/integrations/testing";
import { describe, expect, it } from "vitest";

import manifest from "../app/manifest";
import { passwordChangeErrorMessage } from "./client/password-change";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./password-rules";
import {
  bmwSubtitle,
  deletionLines,
  formatDiskSpace,
  garageSubtitle,
  settingsSections,
  sharingSubtitle,
  storageLine,
  storageNearlyFull,
  storagePercent,
  storageSubtitle
} from "./settings-presentation";

describe("the section list", () => {
  it("shows Administration to administrators only", () => {
    const labels = (role: "member" | "administrator") =>
      settingsSections(role).map(({ label }) => label);
    expect(labels("member")).toEqual([
      "Account",
      "My Garage",
      "BMW CarData",
      "Data & storage",
      "Sharing",
      "Help"
    ]);
    expect(labels("administrator")).toEqual([
      "Account",
      "My Garage",
      "BMW CarData",
      "Data & storage",
      "Sharing",
      "Help",
      "Administration"
    ]);
  });

  it("counts vehicles", () => {
    expect([0, 1, 2].map(garageSubtitle)).toEqual(["No vehicles", "1 vehicle", "2 vehicles"]);
  });

  it("counts active share links", () => {
    expect([0, 1, 2].map(sharingSubtitle)).toEqual([
      "No active links",
      "1 active link",
      "2 active links"
    ]);
  });

  it("words the BMW connection", () => {
    expect(bmwSubtitle(null)).toBe("No vehicle");
    expect(bmwSubtitle("none")).toBe("Not set up");
    expect(bmwSubtitle("live")).toBe("Connected");
    expect(bmwSubtitle("connected_not_streaming")).toBe("Connected");
    expect(bmwSubtitle("action_needed")).toBe("Action needed");
    expect(bmwSubtitle("disconnected")).toBe("Disconnected");
  });

  it("rounds stored bytes", () => {
    expect(storageSubtitle(0)).toBe("Nothing stored");
    expect(storageSubtitle(1)).toBe("Less than 1 MB used");
    expect(storageSubtitle(MEGABYTE - 1)).toBe("Less than 1 MB used");
    expect(storageSubtitle(MEGABYTE)).toBe("1 MB used");
    expect(storageSubtitle(149.6 * MEGABYTE)).toBe("150 MB used");
  });
});

describe("storage", () => {
  it("words the usage and warns from 90 %", () => {
    expect(storageLine(38.2 * MEGABYTE, 250 * MEGABYTE)).toBe("38 MB of 250 MB");
    expect(storageLine(10, 250 * MEGABYTE)).toBe("Less than 1 MB of 250 MB");
    expect(storageLine(0, 250 * MEGABYTE)).toBe("0 MB of 250 MB");
    expect(storageNearlyFull(89.9, 100)).toBe(false);
    expect(storageNearlyFull(90, 100)).toBe(true);
    expect(storagePercent(300, 100)).toBe(100);
    expect(storagePercent(1, 0)).toBe(100);
  });

  it("formats disk space", () => {
    expect(formatDiskSpace(0)).toBe("0 MB");
    expect(formatDiskSpace(512 * MEGABYTE)).toBe("512 MB");
    expect(formatDiskSpace(1536 * MEGABYTE)).toBe("1.5 GB");
  });
});

describe("deletionLines", () => {
  const none = {
    serviceEvents: 0,
    expenses: 0,
    expenseTotalCents: 0,
    expensesWithUnknownAmount: 0,
    refuels: 0,
    tireSets: 0,
    modifications: 0,
    documents: 0,
    galleryPhotos: 0,
    odometerReadings: 0
  };

  it("lists only what exists, with the recorded total", () => {
    expect(deletionLines(none)).toEqual([]);
    const lines = deletionLines({
      ...none,
      serviceEvents: 1,
      expenses: 3,
      expenseTotalCents: 12_050,
      expensesWithUnknownAmount: 1,
      odometerReadings: 1_200
    });
    expect(lines[0]).toBe("1 service event");
    expect(lines[1]).toMatch(/^3 expenses \(.*120\.50.* recorded, 1 with an unknown amount\)$/);
    expect(lines[2]).toBe("1,200 odometer readings");
  });

  it("never shows unknown amounts as zero", () => {
    expect(deletionLines({ ...none, expenses: 2, expensesWithUnknownAmount: 2 })).toEqual([
      "2 expenses (no recorded amount)"
    ]);
  });
});

describe("passwordChangeErrorMessage", () => {
  it("explains each refusal", () => {
    const message = (code?: string, status?: number) =>
      passwordChangeErrorMessage({ code, status });
    expect(message("INVALID_PASSWORD", 400)).toBe("Your current password is incorrect.");
    expect(message(undefined, 429)).toBe("Too many attempts. Try again later.");
    expect(message("SESSION_NOT_FRESH", 403)).toMatch(/sign out, then sign in again/);
    expect(message(undefined, 401)).toBe("Your session has ended. Sign in again.");
    expect(message(undefined, 500)).toBe("The password could not be changed. Try again.");
    expect(passwordChangeErrorMessage(null)).toBe("The password could not be changed. Try again.");
    // The messages name the real rules.
    expect(message("PASSWORD_TOO_SHORT", 400)).toContain(String(PASSWORD_MIN_LENGTH));
    expect(message("PASSWORD_TOO_LONG", 400)).toContain(String(PASSWORD_MAX_LENGTH));
  });
});

describe("the web app manifest", () => {
  const publicDirectory = resolve(import.meta.dirname, "../public");
  const png = (name: string) => {
    const bytes = readFileSync(resolve(publicDirectory, name.replace(/^\//, "")));
    expect(bytes.subarray(1, 4).toString("latin1")).toBe("PNG");
    // IHDR: width, height, then bit depth and colour type (2 = RGB, 6 = RGB with alpha).
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), type: bytes[25] };
  };

  it("names the app and opens it at the Overview", () => {
    expect(manifest()).toMatchObject({
      name: "MBoard",
      short_name: "MBoard",
      id: "/",
      start_url: "/",
      scope: "/",
      display: "standalone",
      background_color: "#0d0f13",
      theme_color: "#0d0f13"
    });
  });

  it("lists icons that exist in the sizes it promises", () => {
    const icons = manifest().icons ?? [];
    expect(icons.map(({ src, purpose }) => [src, purpose])).toEqual([
      ["/icon-192.png", "any"],
      ["/icon-512.png", "any"],
      ["/icon-maskable-512.png", "maskable"]
    ]);
    for (const { src, sizes } of icons) {
      const { width, height } = png(src);
      expect(`${width}x${height}`).toBe(sizes);
    }
    const apple = png("apple-touch-icon.png");
    expect(apple).toEqual({ width: 180, height: 180, type: 2 });
  });

  it("draws the tab icons without a background and the app's icons with one", async () => {
    const app = resolve(import.meta.dirname, "../app");
    const ico = readFileSync(resolve(app, "favicon.ico"));
    const count = ico.readUInt16LE(4);
    const sizes = [];
    for (let index = 0; index < count; index += 1) {
      // Each 16-byte entry: width, …, length at 8, offset at 12.
      const entry = 6 + index * 16;
      const start = ico.readUInt32LE(entry + 12);
      const image = ico.subarray(start, start + ico.readUInt32LE(entry + 8));
      const { format, corner, centre } = await imageAlphaSamples(image);
      expect([format, corner]).toEqual(["png", 0]);
      // The middle stripe, solid up to the rounding of the reduction.
      expect(centre).toBeGreaterThanOrEqual(250);
      sizes.push(ico[entry]);
    }
    expect(sizes).toEqual([16, 32, 48]);
    const svg = readFileSync(resolve(app, "icon.svg"), "utf8");
    expect(svg.match(/<rect /g)).toHaveLength(3);
    for (const { src } of manifest().icons ?? []) {
      const image = readFileSync(resolve(publicDirectory, src.replace(/^\//, "")));
      expect((await imageAlphaSamples(image)).corner, src).toBe(255);
    }
  });
});
