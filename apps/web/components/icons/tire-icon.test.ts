import { Wrench } from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { navigationItems } from "../../lib/navigation";
import { TireIcon } from "./tire-icon";

function svgAttributes(markup: string): Record<string, string> {
  const tag = /^<svg([^>]*)>/.exec(markup)?.[1] ?? "";
  return Object.fromEntries(
    [...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((match) => [match[1] ?? "", match[2] ?? ""])
  );
}

describe("custom tire icon (M6 follow-up)", () => {
  it("matches Lucide's own icon attributes exactly", () => {
    const tire = svgAttributes(renderToStaticMarkup(createElement(TireIcon)));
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
      expect(tire[name], name).toBe(lucide[name]);
    expect(tire).toMatchObject({
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round"
    });
  });

  it("uses no fills and passes the class through like other icons", () => {
    const markup = renderToStaticMarkup(
      createElement(TireIcon, { className: "size-5 text-accent", "aria-hidden": true })
    );
    expect(markup).toContain("lucide-tire");
    expect(markup).toContain("size-5 text-accent");
    expect(markup).not.toMatch(/fill="(?!none)/);
  });

  it("is the Wheels & Tires navigation icon", () => {
    expect(navigationItems.find((item) => item.href === "/wheels-tires")?.icon).toBe("Tire");
  });
});
