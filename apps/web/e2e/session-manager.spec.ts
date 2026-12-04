import { expect, test } from "@playwright/test";

import { accountEmail, openPage, signIn } from "./helpers";

const listSessionsPattern = "**/api/auth/list-sessions";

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

  await openPage(page, "/settings");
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

  await openPage(page, "/settings");
  await expect(
    page.getByText(/active sessions can only be viewed after a recent sign-in/i)
  ).toBeVisible();
  await page.getByRole("button", { name: "Sign out and sign in again" }).click();
  await expect(page).toHaveURL(/\/login$/);

  await page.unroute(listSessionsPattern);
  await signIn(page, email);
  await openPage(page, "/settings");
  await expect(page.getByText("Current session").first()).toBeVisible();
});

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
            userAgent: "Remaining browser",
            expiresAt: "2026-12-28T00:00:00.000Z"
          }
        ]
      : [
          {
            token: "synthetic-session-a",
            userAgent: "Revocation target",
            expiresAt: "2026-12-28T00:00:00.000Z"
          },
          {
            token: "synthetic-session-b",
            userAgent: "Remaining browser",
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

  await openPage(page, "/settings");
  const target = page.getByRole("listitem").filter({ hasText: "Revocation target" });
  await target.getByRole("button", { name: "Revoke" }).click();
  await expect(target.getByRole("button", { name: "Revoking…" })).toBeDisabled();
  releaseFailure();
  await expect(page.getByText(/could not be revoked.*remains in the list/i)).toBeVisible();
  await expect(target).toBeVisible();

  await target.getByRole("button", { name: "Revoke" }).click();
  await expect(target).toHaveCount(0);
  await expect(page.getByText("Remaining browser")).toBeVisible();
});

test("revoking the current session returns to sign-in", async ({ page }, testInfo) => {
  await signIn(page, accountEmail("sessions", testInfo));
  await openPage(page, "/settings");
  const current = page.getByRole("listitem").filter({ hasText: "Current session" }).first();
  await current.getByRole("button", { name: "Revoke" }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test("odometer history shows canonical provenance alongside review status", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("odometer", testInfo));
  await openPage(page, "/settings");
  const history = page.getByRole("heading", { name: "Odometer history" }).locator("..");
  await expect(history.getByText("Manual", { exact: true })).toBeVisible();
  await expect(history.getByText("BMW", { exact: true })).toBeVisible();
  const bmwReading = history.getByRole("listitem").filter({ hasText: "64,010 km" });
  await expect(bmwReading.getByText("BMW", { exact: true })).toBeVisible();
  await expect(bmwReading.getByText("Needs chronological review", { exact: true })).toBeVisible();
});
