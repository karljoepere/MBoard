import { expect, test } from "@playwright/test";

import { accountEmail, openPage, signIn } from "./helpers";

const listSessionsPattern = "**/api/auth/list-sessions";
const MUTED = "rgb(161, 165, 175)";
const DANGER = "rgb(244, 100, 110)";

test("session manager separates loading, failure, retry, and empty states", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("sessions", testInfo));
  let releaseFirst!: () => void;
  const firstResponse = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let responseMode: "error" | "empty" = "error";
  await page.route(listSessionsPattern, async (route) => {
    if (responseMode === "error") {
      await firstResponse;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ code: "INTERNAL_SERVER_ERROR", message: "Synthetic failure" })
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });

  await openPage(page, "/settings/account");
  await expect(page.getByText("Loading active sessions…")).toBeVisible();
  releaseFirst();
  await expect(page.getByText("Sessions could not be loaded.")).toBeVisible();
  await expect(page.getByText("Loading active sessions…")).toHaveCount(0);
  responseMode = "empty";
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("No active sessions were returned.")).toBeVisible();
});

test("stale sessions require secure sign-out and fresh sign-in", async ({ page }, testInfo) => {
  const email = accountEmail("sessions", testInfo);
  await signIn(page, email);
  await page.route(listSessionsPattern, async (route) => {
    await route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ code: "SESSION_NOT_FRESH", message: "Session is not fresh" })
    });
  });

  await openPage(page, "/settings/account");
  // A normal state, not an error.
  const explanation = page.getByText(/active sessions can only be viewed after a recent sign-in/i);
  await expect(explanation).toBeVisible();
  await expect(explanation).toHaveCSS("color", MUTED);
  const signOut = page.getByRole("button", { name: "Sign out and sign in again" });

  // A sign-out that fails is an error.
  const signOutPattern = "**/api/auth/sign-out";
  await page.route(signOutPattern, (route) =>
    route.fulfill({ status: 500, contentType: "application/json", body: "{}" })
  );
  await signOut.click();
  await expect(page.getByText(/^Sign-out failed/)).toHaveCSS("color", DANGER);
  await page.unroute(signOutPattern);
  await signOut.click();
  await expect(page).toHaveURL(/\/login$/);

  await page.unroute(listSessionsPattern);
  await signIn(page, email);
  await openPage(page, "/settings/account");
  await expect(page.getByText("This device").first()).toBeVisible();
});

const REVOKED_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:151.0) Gecko/20100101 Firefox/151.0";
const REMAINING_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0";

test("failed revocation keeps the row and successful revocation reloads server state", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("sessions", testInfo));
  let revoked = false;
  await page.route(listSessionsPattern, async (route) => {
    const sessions = revoked
      ? [
          {
            token: "synthetic-session-b",
            userAgent: REMAINING_AGENT,
            updatedAt: "2026-11-28T00:00:00.000Z",
            expiresAt: "2026-12-28T00:00:00.000Z"
          }
        ]
      : [
          {
            token: "synthetic-session-a",
            userAgent: REVOKED_AGENT,
            updatedAt: "2026-11-28T00:00:00.000Z",
            expiresAt: "2026-12-28T00:00:00.000Z"
          },
          {
            token: "synthetic-session-b",
            userAgent: REMAINING_AGENT,
            updatedAt: "2026-11-28T00:00:00.000Z",
            expiresAt: "2026-12-28T00:00:00.000Z"
          }
        ];
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(sessions)
    });
  });
  let revokeAttempt = 0;
  let releaseFailure!: () => void;
  const failureGate = new Promise<void>((resolve) => {
    releaseFailure = resolve;
  });
  await page.route("**/api/auth/revoke-session", async (route) => {
    revokeAttempt += 1;
    if (revokeAttempt === 1) {
      await failureGate;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ code: "INTERNAL_SERVER_ERROR", message: "Synthetic failure" })
      });
      return;
    }
    revoked = true;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: true })
    });
  });

  await openPage(page, "/settings/account");
  const target = page.getByTestId("session-row").filter({ hasText: "Firefox on Linux" });
  // The whole string is only the row's tooltip; the button is named by the readable label.
  await expect(target).toHaveAttribute("title", REVOKED_AGENT);
  await expect(target.getByRole("button")).toHaveAccessibleName("Sign out Firefox on Linux");
  await expect(page.getByText(/Mozilla/)).toHaveCount(0);
  await target.getByRole("button", { name: /^Sign out/ }).click();
  await expect(target.getByRole("button", { name: /^Sign out/ })).toBeDisabled();
  await expect(target).toContainText("Signing out…");
  releaseFailure();
  await expect(page.getByText(/could not be revoked.*remains in the list/i)).toBeVisible();
  await expect(target).toBeVisible();

  await target.getByRole("button", { name: /^Sign out/ }).click();
  await expect(target).toHaveCount(0);
  await expect(page.getByText("Edge on Windows")).toBeVisible();
});

test("revoking the current session returns to sign-in", async ({ page }, testInfo) => {
  await signIn(page, accountEmail("sessions", testInfo));
  await openPage(page, "/settings/account");
  const current = page.getByTestId("session-row").filter({ hasText: "This device" }).first();
  await current.getByRole("button", { name: /^Sign out/ }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test("odometer history shows canonical provenance alongside review status", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("odometer", testInfo));
  await openPage(page, "/settings/garage");
  const history = page.getByRole("heading", { name: "Odometer history" }).locator("..");
  await expect(history.getByText("Manual", { exact: true })).toBeVisible();
  await expect(history.getByText("BMW", { exact: true })).toBeVisible();
  const bmwReading = history.getByRole("listitem").filter({ hasText: "64,010 km" });
  await expect(bmwReading.getByText("BMW", { exact: true })).toBeVisible();
  await expect(bmwReading.getByText("Needs chronological review", { exact: true })).toBeVisible();
});
