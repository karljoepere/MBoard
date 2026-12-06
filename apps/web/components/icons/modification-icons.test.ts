import { MODIFICATION_CATEGORY_KEYS } from "@mboard/domain";
import { Car, Cpu, Engine, Wrench } from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  BrakesIcon,
  ExhaustIcon,
  InteriorIcon,
  MODIFICATION_CATEGORY_ICONS,
  SuspensionIcon
} from "./modification-icons";
import { TireIcon } from "./tire-icon";

function svgAttributes(markup: string): Record<string, string> {
  const tag = /^<svg([^>]*)>/.exec(markup)?.[1] ?? "";
  return Object.fromEntries(
    [...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((match) => [match[1] ?? "", match[2] ?? ""])
  );
}

const customIcons = [
  ["exhaust", ExhaustIcon],
  ["suspension", SuspensionIcon],
  ["brakes", BrakesIcon],
  ["interior", InteriorIcon]
] as const;

describe("custom modification category icons (M9 follow-up)", () => {
  it.each(customIcons)("%s matches Lucide's own icon attributes exactly", (_name, Icon) => {
    const custom = svgAttributes(renderToStaticMarkup(createElement(Icon)));
    const lucide = svgAttributes(renderToStaticMarkup(createElement(Wrench)));
    for (const name of [
      "xmlns",
      "width",
      "height",
      "viewBox",
      "fill",
      "stroke",
      "stroke-width",
      "stroke-linecap",
      "stroke-linejoin"
    ])
      expect(custom[name], name).toBe(lucide[name]);
    expect(custom).toMatchObject({
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round"
    });
  });

  it.each(customIcons)("%s renders its shapes and passes the class through", (name, Icon) => {
    const markup = renderToStaticMarkup(
      createElement(Icon, { className: "size-5 text-accent", "aria-hidden": true })
    );
    expect(markup).toContain(`lucide-${name}`);
    expect(markup).toContain("size-5 text-accent");
    expect(markup).toMatch(/<(circle|path) /);
  });

  it("uses no fills except the brake disc's six drilled holes", () => {
    for (const Icon of [ExhaustIcon, SuspensionIcon, InteriorIcon])
      expect(renderToStaticMarkup(createElement(Icon))).not.toMatch(/fill="(?!none)/);
    const brakes = renderToStaticMarkup(createElement(BrakesIcon));
    const filled = [...brakes.matchAll(/<circle[^>]*fill="currentColor"[^>]*>/g)].map(
      (match) => match[0]
    );
    expect(filled).toHaveLength(6);
    for (const hole of filled) {
      expect(hole).toContain('r="0.8"');
      expect(hole).toContain('stroke="none"');
    }
    expect(brakes.replace(/<circle[^>]*r="0.8"[^>]*>/g, "")).not.toMatch(/fill="(?!none)/);
  });

  it("maps all nine categories to their icons", () => {
    expect(Object.keys(MODIFICATION_CATEGORY_ICONS).sort()).toEqual(
      [...MODIFICATION_CATEGORY_KEYS].sort()
    );
    expect(MODIFICATION_CATEGORY_ICONS).toEqual({
      exhaust: ExhaustIcon,
      suspension: SuspensionIcon,
      brakes: BrakesIcon,
      intake_engine: Engine,
      wheels_hubs: TireIcon,
      exterior: Car,
      interior: InteriorIcon,
      electronics_coding: Cpu,
      other: Wrench
    });
    for (const category of MODIFICATION_CATEGORY_KEYS)
      expect(
        renderToStaticMarkup(createElement(MODIFICATION_CATEGORY_ICONS[category])),
        category
      ).toMatch(/^<svg/);
  });
});
