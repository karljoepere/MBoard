import { MapPin } from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MapPinFilledIcon } from "./map-pin-icon";

function svgAttributes(markup: string): Record<string, string> {
  const tag = /^<svg([^>]*)>/.exec(markup)?.[1] ?? "";
  return Object.fromEntries(
    [...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((match) => [match[1] ?? "", match[2] ?? ""])
  );
}

describe("filled map pin icon (M10b photo location)", () => {
  it("uses Lucide's grid and attributes", () => {
    const pin = svgAttributes(renderToStaticMarkup(createElement(MapPinFilledIcon)));
    const lucide = svgAttributes(renderToStaticMarkup(createElement(MapPin)));
    for (const name of ["xmlns", "width", "height", "viewBox"])
      expect(pin[name], name).toBe(lucide[name]);
    expect(pin.viewBox).toBe("0 0 24 24");
  });

  it("is one filled shape in the current colour with an even-odd hole and no stroke", () => {
    const markup = renderToStaticMarkup(
      createElement(MapPinFilledIcon, { className: "size-4 text-foreground", "aria-hidden": true })
    );
    expect(markup).toContain("lucide-map-pin-filled");
    expect(markup).toContain("size-4 text-foreground");
    const paths = [...markup.matchAll(/<path([^>]*)>/g)].map((match) => match[1] ?? "");
    expect(paths).toHaveLength(1);
    expect(paths[0]).toContain('fill="currentColor"');
    expect(paths[0]).toContain('fill-rule="evenodd"');
    expect(paths[0]).toContain('stroke="none"');
    // Two sub-paths: the marker outline and the round hole.
    expect(paths[0]?.match(/M/g)).toHaveLength(2);
  });
});
