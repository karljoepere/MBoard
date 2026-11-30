import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  PRIORITY_BADGE_CLASS,
  actionItemFacts,
  actionItemsHeading,
  attachmentCountLabel,
  priorityBadge
} from "./action-item-presentation";

describe("priority badge (M5d)", () => {
  it("always has a text label and a token colour per priority", () => {
    expect(priorityBadge("high")).toEqual({
      label: "High",
      className: "border-priority-high/50 bg-priority-high/10 text-priority-high"
    });
    expect(priorityBadge("medium")).toEqual({
      label: "Medium",
      className: "border-priority-medium/50 bg-priority-medium/10 text-priority-medium"
    });
    expect(priorityBadge("low")).toEqual({
      label: "Low",
      className: "border-border bg-white/[0.04] text-priority-low"
    });
  });

  // WCAG 2.x relative luminance and contrast ratio.
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map(
      (index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255
    );
    const [r, g, b] = channels.map((value) =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    ) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (light + 0.05) / (dark + 0.05);
  };
  /** An sRGB blend of `top` at `alpha` over `bottom`, like Tailwind's `bg-…/10` tint. */
  const blend = (top: string, alpha: number, bottom: string) =>
    `#${[1, 3, 5]
      .map((index) => {
        const value =
          alpha * Number.parseInt(top.slice(index, index + 2), 16) +
          (1 - alpha) * Number.parseInt(bottom.slice(index, index + 2), 16);
        return Math.round(value).toString(16).padStart(2, "0");
      })
      .join("")}`;

  it("meets WCAG AA (4.5:1) on the dark surfaces and on its own badge tint", () => {
    const css = readFileSync(resolve(import.meta.dirname, "../app/globals.css"), "utf8");
    const token = (name: string) => {
      const match = new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`, "i").exec(css);
      if (!match?.[1]) throw new Error(`Missing token ${name}`);
      return match[1];
    };
    const surfaces = [token("background"), token("surface"), token("surface-raised")];
    for (const priority of Object.keys(PRIORITY_BADGE_CLASS)) {
      const text = token(`priority-${priority}`);
      for (const surface of surfaces) {
        expect(contrast(text, surface), `${priority} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        expect(
          contrast(text, blend(text, 0.1, surface)),
          `${priority} on its tint over ${surface}`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("action-item rows (M5d)", () => {
  it("states the status only when it is not open, and the deadline when set", () => {
    expect(actionItemFacts({ status: "open", deadlineOn: "" })).toEqual([]);
    expect(actionItemFacts({ status: "in_progress", deadlineOn: "2026-05-02" })).toEqual([
      "In progress",
      "Deadline 2 May 2026"
    ]);
    expect(actionItemFacts({ status: "completed", deadlineOn: "" })).toEqual(["Completed"]);
  });

  it("labels the columns and the attachment count", () => {
    expect(actionItemsHeading("issue", 2)).toBe("Issues (2)");
    expect(actionItemsHeading("task", 0)).toBe("Tasks (0)");
    expect(attachmentCountLabel(1)).toBe("1 attachment");
    expect(attachmentCountLabel(3)).toBe("3 attachments");
  });
});
