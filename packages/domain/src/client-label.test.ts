import { describe, expect, it } from "vitest";

import { clientLabel } from "./client-label";

const WEBKIT = "AppleWebKit/537.36 (KHTML, like Gecko)";
const IOS_WEBKIT = "AppleWebKit/605.1.15 (KHTML, like Gecko)";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X)";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X)";
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K)";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64)";
const CHROMEOS = "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)";

describe("clientLabel", () => {
  it.each([
    [`${WINDOWS} ${WEBKIT} Chrome/158.0.0.0 Safari/537.36`, "Chrome on Windows"],
    [`${MAC} ${WEBKIT} Chrome/158.0.0.0 Safari/537.36`, "Chrome on macOS"],
    [`${LINUX} ${WEBKIT} Chrome/158.0.0.0 Safari/537.36`, "Chrome on Linux"],
    [`${CHROMEOS} ${WEBKIT} Chrome/158.0.0.0 Safari/537.36`, "Chrome on ChromeOS"],
    [`${ANDROID} ${WEBKIT} Chrome/158.0.0.0 Mobile Safari/537.36`, "Chrome on Android"],
    [`${IPHONE} ${IOS_WEBKIT} CriOS/158.0.7000.10 Mobile/15E148 Safari/604.1`, "Chrome on iPhone"],
    [`${WINDOWS} ${WEBKIT} HeadlessChrome/158.0.0.0 Safari/537.36`, "Chrome on Windows"],
    [`${WINDOWS} ${WEBKIT} Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0`, "Edge on Windows"],
    [`${MAC} ${WEBKIT} Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0`, "Edge on macOS"],
    [
      `${ANDROID} ${WEBKIT} Chrome/158.0.0.0 Mobile Safari/537.36 EdgA/158.0.0.0`,
      "Edge on Android"
    ],
    [
      `${IPHONE} ${IOS_WEBKIT} Version/19.0 EdgiOS/158.0.0.0 Mobile/15E148 Safari/604.1`,
      "Edge on iPhone"
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:151.0) Gecko/20100101 Firefox/151.0",
      "Firefox on Windows"
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:151.0) Gecko/20100101 Firefox/151.0",
      "Firefox on macOS"
    ],
    [
      "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:151.0) Gecko/20100101 Firefox/151.0",
      "Firefox on Linux"
    ],
    ["Mozilla/5.0 (Android 15; Mobile; rv:151.0) Gecko/151.0 Firefox/151.0", "Firefox on Android"],
    [`${IPHONE} ${IOS_WEBKIT} FxiOS/151.0 Mobile/15E148 Safari/605.1.15`, "Firefox on iPhone"],
    [`${IPHONE} ${IOS_WEBKIT} Version/19.1 Mobile/15E148 Safari/604.1`, "Safari on iPhone"],
    [`${IPAD} ${IOS_WEBKIT} Version/18.5 Mobile/15E148 Safari/604.1`, "Safari on iPad"],
    [`${MAC} ${IOS_WEBKIT} Version/19.1 Safari/605.1.15`, "Safari on macOS"],
    [`${WINDOWS} ${WEBKIT} Chrome/158.0.0.0 Safari/537.36 OPR/124.0.0.0`, "Opera on Windows"],
    [
      `${ANDROID} ${WEBKIT} SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`,
      "Samsung Internet on Android"
    ]
  ])("%s", (userAgent, label) => {
    expect(clientLabel(userAgent)).toBe(label);
  });

  it("takes an iPad in its default desktop mode for the Mac it claims to be", () => {
    expect(
      clientLabel(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15"
      )
    ).toBe("Safari on macOS");
  });

  it("names the part it recognises", () => {
    expect(clientLabel(`${WINDOWS} SomethingNew/1.0`)).toBe("Unknown browser on Windows");
    expect(clientLabel("Mozilla/5.0 (Haiku) Firefox/151.0")).toBe("Firefox on unknown system");
    // An app's web view on an iPhone, and the old Android browser, are not Safari.
    expect(clientLabel(`${IPHONE} ${IOS_WEBKIT} Mobile/15E148`)).toBe("Unknown browser on iPhone");
    expect(
      clientLabel(
        "Mozilla/5.0 (Linux; U; Android 4.0.3) AppleWebKit/534.30 (KHTML, like Gecko) Version/4.0 Mobile Safari/534.30"
      )
    ).toBe("Unknown browser on Android");
  });

  it("survives a missing or meaningless value", () => {
    for (const missing of [null, undefined, "", "   "])
      expect(clientLabel(missing)).toBe("Unknown client");
    for (const garbage of ["curl/8.9.1", "x", "<script>alert(1)</script>", "\u0000\u{1f600}"])
      expect(clientLabel(garbage)).toBe("Unknown browser on unknown system");
    expect(clientLabel("Chrome/".repeat(50_000))).toBe("Chrome on unknown system");
  });
});
