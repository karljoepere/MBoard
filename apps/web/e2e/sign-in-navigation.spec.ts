import { expect, test, type Page, type TestInfo } from "./fixtures";

import { setupKeyOf, totpCode } from "../test/totp";
import { accountEmail, e2ePassword, openPage } from "./helpers";

// M12b follow-up (owner's UI test, 21 Dec 2026): after an accepted code the sign-in once stayed on
// "Checking…" until a manual reload. A confirmed sign-in or sign-out now moves with a full page
// load (`lib/client/full-page-load.ts`). These tests hold the next page back so the move is slow,
// and check that it still arrives by itself, that the pending text stays until it does, that the
// previous page's JavaScript state is gone (a full load), and that Back after signing out shows no
// private page. One synthetic account per project (`e2e-m12b-nav-<project>`, see seed.ts), with
// four sign-ins in total (the per-email limit is five a minute).

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name === "tablet", "Sign-in navigation runs on desktop and mobile.");
});

const SLOW_MS = 2_500;
const ARRIVAL_TIMEOUT = 20_000;
const origin = "http://127.0.0.1:3100";

/** Holds back every request for `pathname` (the page and its RSC requests) by SLOW_MS. */
async function slowDown(page: Page, pathname: "/" | "/login") {
  await page.route(
    (url) => url.pathname === pathname,
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
      await route.continue().catch(() => {});
    }
  );
}

/**
 * Marks the current document (a full page load starts a new one without the mark) and records the
 * buttons as they are when it is left. Playwright waits for a navigation to finish before it looks
 * at the page, so the page itself keeps this in `sessionStorage`, which the next document of the
 * tab can read.
 */
async function markDocument(page: Page) {
  await page.evaluate(() => {
    (window as Window & { __mboardBefore?: boolean }).__mboardBefore = true;
    sessionStorage.removeItem("e2e-buttons-when-left");
    window.addEventListener("pagehide", () => {
      const buttons = Array.from(
        document.querySelectorAll("button"),
        (button) => `${button.textContent?.trim()}${button.disabled ? " [disabled]" : ""}`
      );
      sessionStorage.setItem("e2e-buttons-when-left", JSON.stringify(buttons));
    });
  });
}

/** The next page arrives by itself in a new document; the pending button stayed until then. */
async function expectSlowArrival(page: Page, pendingText: string, heading: string) {
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible({
    timeout: ARRIVAL_TIMEOUT
  });
  expect(
    await page.evaluate(() => (window as Window & { __mboardBefore?: boolean }).__mboardBefore)
  ).toBeUndefined();
  const left = await page.evaluate(() => {
    const value = sessionStorage.getItem("e2e-buttons-when-left");
    sessionStorage.removeItem("e2e-buttons-when-left");
    return value;
  });
  expect(JSON.parse(left ?? "[]")).toContain(`${pendingText} [disabled]`);
}

async function openSignIn(page: Page) {
  await page.goto("/login");
  await expect(page.locator("form[data-ready]")).toHaveAttribute("data-ready", "true", {
    timeout: 60_000
  });
  await expect(page.getByTestId("sign-in-loading")).toHaveCount(0);
}

/** Signs out through the sidebar (desktop) or "Sign out this device" (phones have no sidebar). */
async function signOut(page: Page, testInfo: TestInfo) {
  if (testInfo.project.name === "desktop") {
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    return "Signing out…";
  }
  await page.getByRole("button", { name: "Sign out this device" }).click();
  return "Signing out…";
}

/** Somewhere to be when signing out, reached with a client-side navigation or a page load. */
async function leaveOverview(page: Page, testInfo: TestInfo) {
  if (testInfo.project.name === "desktop") {
    await page.getByRole("link", { name: "Maintenance" }).first().click();
    await expect(page).toHaveURL(/\/maintenance$/);
    await expect(page.getByRole("heading", { level: 1, name: "Maintenance" })).toBeVisible();
  } else {
    await openPage(page, "/settings/account");
    await expect(page.getByRole("button", { name: "Sign out this device" })).toBeVisible();
  }
}

async function expectBackShowsNoPrivatePage(page: Page, email: string) {
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible({
    timeout: ARRIVAL_TIMEOUT
  });
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toHaveCount(0);
  await expect(page.getByText(email)).toHaveCount(0);
}

test("password sign-in and sign-out arrive by themselves, also when the next page is slow", async ({
  page
}, testInfo) => {
  test.setTimeout(90_000);
  const email = accountEmail("m12b-nav", testInfo);

  await openSignIn(page);
  await markDocument(page);
  await slowDown(page, "/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(e2ePassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expectSlowArrival(page, "Signing in…", "Overview");
  await expect(page).toHaveURL(/\/$/);
  await page.unrouteAll({ behavior: "wait" });

  await leaveOverview(page, testInfo);
  if (testInfo.project.name === "desktop") {
    // A sign-out the server refuses must not look as if it worked.
    await page.route("**/api/auth/sign-out", (route) =>
      route.fulfill({ status: 500, json: { message: "refused" } })
    );
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Sign-out failed" })).toHaveText(
      "Sign-out failed. You are still signed in; try again."
    );
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeEnabled();
    await expect(page).toHaveURL(/\/maintenance$/);
    await page.unroute("**/api/auth/sign-out");
  }

  await markDocument(page);
  await slowDown(page, "/login");
  const pendingText = await signOut(page, testInfo);
  await expectSlowArrival(page, pendingText, "Sign in");
  await page.unrouteAll({ behavior: "wait" });
  await expectBackShowsNoPrivatePage(page, email);
});

test("app-code and backup-code sign-in arrive by themselves, also when the Overview is slow", async ({
  page
}, testInfo) => {
  test.setTimeout(90_000);
  const email = accountEmail("m12b-nav", testInfo);
  const headers = { origin, "content-type": "application/json" };

  // Two-factor on through the API (the Settings flow has its own tests in two-factor.spec.ts).
  const api = page.request;
  expect(
    (
      await api.post("/api/auth/sign-in/email", { headers, data: { email, password: e2ePassword } })
    ).status()
  ).toBe(200);
  const enabled = (await (
    await api.post("/api/auth/two-factor/enable", { headers, data: { password: e2ePassword } })
  ).json()) as { totpURI: string; backupCodes: string[] };
  const key = setupKeyOf(enabled.totpURI);
  expect(
    (
      await api.post("/api/auth/two-factor/verify-totp", { headers, data: { code: totpCode(key) } })
    ).status()
  ).toBe(200);
  expect((await api.post("/api/auth/sign-out", { headers, data: {} })).status()).toBe(200);
  await page.context().clearCookies();

  for (const kind of ["app", "backup"] as const) {
    await openSignIn(page);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(e2ePassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Enter your code" })).toBeVisible();
    if (kind === "backup") {
      await page.getByRole("button", { name: "Use a backup code" }).click();
      await page.getByLabel("Backup code").fill(enabled.backupCodes[0]!);
    } else {
      await page.getByLabel("6-digit code").fill(totpCode(key));
    }
    await markDocument(page);
    await slowDown(page, "/");
    await page.getByRole("button", { name: "Continue" }).click();
    await expectSlowArrival(page, "Checking…", "Overview");
    await expect(page).toHaveURL(/\/$/);
    await page.unrouteAll({ behavior: "wait" });

    await leaveOverview(page, testInfo);
    await markDocument(page);
    const pendingText = await signOut(page, testInfo);
    await expectSlowArrival(page, pendingText, "Sign in");
    await expectBackShowsNoPrivatePage(page, email);
  }
});

test("a sign-in page whose scripts never load says so and stays locked", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "One width is enough for a missing script.");
  // Every script fails, as on a broken connection: React never hydrates the form.
  await page.route("**/*.js", (route) => route.abort());
  await page.goto("/login");
  const hint = page.getByTestId("sign-in-loading");
  await expect(hint).toBeHidden();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeDisabled();
  await expect(hint).toBeVisible({ timeout: 12_000 });
  await expect(hint).toHaveText("Still loading. If the button stays grey, reload the page.");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeDisabled();
  await expect(page.locator("form[data-ready]")).toHaveAttribute("data-ready", "false");
});
