/**
 * A short name for a session's browser, such as "Chrome on Windows", from its user-agent string
 * (M11a follow-up). The string is whatever the client chose to send: it is for display only, and
 * nothing may be decided from it.
 */

type Rule = readonly [name: string, pattern: RegExp];

/** First match wins: most browsers also name the ones they descend from (Edge names Chrome). */
const BROWSERS: readonly Rule[] = [
  ["Edge", /\bEdg(?:e|A|iOS)?\//],
  ["Opera", /\b(?:OPR|OPT|Opera)\//],
  ["Samsung Internet", /\bSamsungBrowser\//],
  ["Firefox", /\b(?:Firefox|FxiOS)\//],
  // No word boundary: headless Chrome calls itself "HeadlessChrome".
  ["Chrome", /(?:Chrome|CriOS|Chromium)\//]
];

/** First match wins: iPhones and iPads say "like Mac OS X", and Android and ChromeOS say Linux. */
const SYSTEMS: readonly Rule[] = [
  ["iPhone", /\biPhone\b/],
  ["iPad", /\biPad\b/],
  ["Android", /\bAndroid\b/],
  ["ChromeOS", /\bCrOS\b/],
  ["Windows", /\bWindows\b/],
  ["macOS", /\b(?:Macintosh|Mac OS X)\b/],
  ["Linux", /\bLinux\b/]
];

function firstMatch(rules: readonly Rule[], text: string): string | undefined {
  return rules.find(([, pattern]) => pattern.test(text))?.[0];
}

/** Safari has no name of its own: it is the one with a "Version/" and "Safari/", off Android. */
function isSafari(text: string): boolean {
  return /\bVersion\//.test(text) && /\bSafari\//.test(text) && !/\bAndroid\b/.test(text);
}

export function clientLabel(userAgent: string | null | undefined): string {
  if (!userAgent?.trim()) return "Unknown client";
  const browser =
    firstMatch(BROWSERS, userAgent) ?? (isSafari(userAgent) ? "Safari" : "Unknown browser");
  return `${browser} on ${firstMatch(SYSTEMS, userAgent) ?? "unknown system"}`;
}
