import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

// M5d: colour tokens and base rules read straight from globals.css and the component sources.

const webRoot = resolve(import.meta.dirname, "..");
const css = readFileSync(join(webRoot, "app/globals.css"), "utf8");

function token(name: string): string {
  const match = new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`, "i").exec(css);
  if (!match?.[1]) throw new Error(`Missing token ${name}`);
  return match[1];
}

/** WCAG 2.x relative luminance and contrast ratio. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)) as [
      number,
      number,
      number
    ];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** An sRGB blend of `top` at `alpha` over `bottom` (Tailwind's `bg-…/80` and tints). */
function blend(top: string, alpha: number, bottom: string): string {
  return `#${[1, 3, 5]
    .map((index) =>
      Math.round(
        alpha * Number.parseInt(top.slice(index, index + 2), 16) +
          (1 - alpha) * Number.parseInt(bottom.slice(index, index + 2), 16)
      )
        .toString(16)
        .padStart(2, "0")
    )
    .join("")}`;
}

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("overdue/error red (M5d)", () => {
  const background = token("background");
  const surface = token("surface");
  const card = blend(surface, 0.8, background);

  it("meets WCAG AA for small text on every surface, including its own 10 % tint", () => {
    const danger = token("danger");
    for (const backdrop of [background, surface, card, token("surface-raised")]) {
      expect(contrast(danger, backdrop), `danger on ${backdrop}`).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(danger, blend(danger, 0.1, backdrop)),
        `danger on its tint over ${backdrop}`
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps white text on the solid destructive fill at WCAG AA", () => {
    expect(contrast("#ffffff", token("danger-strong"))).toBeGreaterThanOrEqual(4.5);
  });

  it("uses the strong fill for solid backgrounds and the AA red for text", () => {
    const offenders: string[] = [];
    for (const file of [
      ...sources(join(webRoot, "app")),
      ...sources(join(webRoot, "components"))
    ]) {
      const text = readFileSync(file, "utf8");
      if (/\bbg-danger(?!-strong)/.test(text)) offenders.push(`${file}: bg-danger`);
      if (/\btext-danger-strong\b/.test(text)) offenders.push(`${file}: text-danger-strong`);
    }
    expect(offenders).toEqual([]);
  });
});

describe("pointer cursor base rule (M5d)", () => {
  it("gives enabled buttons and button-like controls the pointer, never disabled ones", () => {
    const rule = /@layer base\s*{\s*([^{}]+){\s*cursor:\s*pointer;\s*}/.exec(css);
    expect(rule?.[1]).toBeDefined();
    const selectors = (rule?.[1] ?? "").split(",").map((selector) => selector.trim());
    expect(selectors).toContain('button:not(:disabled):not([aria-disabled="true"])');
    expect(selectors).toContain('[role="button"]:not([aria-disabled="true"])');
    expect(selectors).toContain("summary");
  });
});
