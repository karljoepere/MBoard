/**
 * The Playwright API with one automatic check (M12a): every test fails when a page of its context
 * reports a Content Security Policy violation, so the app-wide nonce CSP can't silently block a
 * script, style, image or connection. Chromium reports violations as browser log entries, which
 * Playwright's console event doesn't carry, so an init script (added by Playwright outside the
 * page's CSP) forwards each `securitypolicyviolation` event to the console. Specs import `test`
 * and `expect` from here. Pages of contexts a test creates itself (`browser.newContext()`) are
 * not watched.
 */
import { test as base, expect } from "@playwright/test";

export * from "@playwright/test";

const MARKER = "[mboard-csp-violation]";

export const test = base.extend<{ cspViolations: void }>({
  cspViolations: [
    async ({ context }, use) => {
      const violations: string[] = [];
      await context.addInitScript((marker: string) => {
        document.addEventListener("securitypolicyviolation", (event) => {
          console.error(
            `${marker} ${event.effectiveDirective} blocked ${event.blockedURI || "inline"} on ${location.pathname} from ${event.sourceFile || "?"}:${event.lineNumber}:${event.columnNumber}`
          );
        });
      }, MARKER);
      context.on("console", (message) => {
        const text = message.text();
        if (text.startsWith(MARKER) || /Content Security Policy/i.test(text)) violations.push(text);
      });
      await use();
      expect(violations, "CSP violations in the browser").toEqual([]);
    },
    { auto: true }
  ]
});
