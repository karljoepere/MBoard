import { readFile } from "node:fs/promises";

import { expect, test, type Browser, type Page, type TestInfo } from "./fixtures";

import { setupKeyOf, totpCode } from "../test/totp";
import { LONG_FLOW_TIMEOUT, accountEmail, e2ePassword, openPage, signIn } from "./helpers";

// Milestone 12b: two-factor sign-in (ADR-027). One synthetic member per project
// (`e2e-m12b-<project>`, see seed.ts) turns it on, signs in with an app code, a backup code and a
// remembered device, makes new backup codes and turns it off again. Codes come from the setup
// key the page shows, as an authenticator app would make them; a code stays valid for its own
// 30-second step and the next, so no test waits for a step boundary.

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name === "tablet", "Two-factor sign-in runs on desktop and mobile.");
});

async function freshContext(browser: Browser, testInfo: TestInfo) {
  const baseURL = testInfo.project.use.baseURL;
  if (!baseURL) throw new Error("The Playwright baseURL is not configured.");
  return browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(dimensions.scrollWidth, `${label} overflowed`).toBeLessThanOrEqual(dimensions.clientWidth);
  // The dialog scrolls on its own; nothing inside it may need sideways scrolling either.
  const dialog = page.getByRole("dialog");
  if (await dialog.isVisible()) {
    const inner = await dialog.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth
    }));
    expect(inner.scrollWidth, `${label} dialog overflowed`).toBeLessThanOrEqual(inner.clientWidth);
  }
}

/** The project width plus 320 px (phone) or 768 and 1024 px (desktop), without overflow. */
async function checkWidths(page: Page, testInfo: TestInfo, label: string) {
  await expectNoHorizontalOverflow(page, `${testInfo.project.name} ${label}`);
  const original = page.viewportSize();
  if (!original) return;
  for (const width of testInfo.project.name === "mobile" ? [320] : [768, 1024]) {
    await page.setViewportSize({ width, height: original.height });
    await expectNoHorizontalOverflow(page, `${width}px ${label}`);
  }
  await page.setViewportSize(original);
}

/** The password step of the sign-in form, without waiting for a navigation. */
async function submitPassword(page: Page, email: string) {
  await page.goto("/login");
  const form = page.locator("form[data-ready]");
  await expect(form).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(e2ePassword);
  await page.getByRole("button", { name: "Sign in" }).click();
}

const codeField = (page: Page) => page.getByLabel("6-digit code");

test("the code step stays on the sign-in page and explains every refusal", async ({ page }) => {
  // The answers are fulfilled here: the real ones (and their limits) are covered by
  // two-factor.integration.test.ts. No account is signed in.
  await page.route("**/api/auth/sign-in/email", (route) =>
    route.fulfill({ status: 200, json: { twoFactorRedirect: true, twoFactorMethods: ["totp"] } })
  );
  let answer: { status: number; code?: string } = { status: 401, code: "INVALID_CODE" };
  await page.route("**/api/auth/two-factor/verify-*", (route) =>
    route.fulfill({ status: answer.status, json: { code: answer.code, message: "refused" } })
  );

  await submitPassword(page, "nobody@example.invalid");
  await expect(page.getByRole("heading", { level: 1, name: "Enter your code" })).toBeVisible();
  await expect(
    page.getByText("Open your authenticator app and enter the 6-digit code for MBoard.")
  ).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("Password")).toHaveCount(0);
  const code = codeField(page);
  await expect(code).toBeFocused();
  await expect(code).toHaveAttribute("inputmode", "numeric");
  await expect(code).toHaveAttribute("autocomplete", "one-time-code");
  const remember = page.getByLabel("Remember this device for 30 days");
  await expect(remember).not.toBeChecked();

  // No automatic submit: six digits alone send nothing.
  let checks = 0;
  page.on("request", (request) => {
    if (request.url().includes("/two-factor/verify-")) checks += 1;
  });
  await code.fill("123456");
  await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();
  expect(checks).toBe(0);

  await code.fill("12345");
  await page.keyboard.press("Enter");
  await expect(page.locator("main form").getByRole("alert")).toHaveText(
    "Enter the 6 digits from the app."
  );

  await code.fill("123 456");
  await page.keyboard.press("Enter");
  await expect(page.locator("main form").getByRole("alert")).toHaveText(
    "That code isn't right. Check the app and try again."
  );
  await expect(page).toHaveURL(/\/login$/);

  await page.getByRole("button", { name: "Use a backup code" }).click();
  const backup = page.getByLabel("Backup code");
  await expect(backup).toBeFocused();
  await expect(
    page.getByText("Enter one of your backup codes. Each code works once.")
  ).toBeVisible();
  await page.getByRole("button", { name: "Use the authenticator app" }).click();
  await expect(codeField(page)).toBeFocused();

  for (const [status, failure, message] of [
    [429, "ACCOUNT_TEMPORARILY_LOCKED", /15 minutes/],
    [400, "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE", /sign in again/i],
    [401, "INVALID_TWO_FACTOR_COOKIE", /sign in again/i]
  ] as const) {
    answer = { status, code: failure };
    await codeField(page).fill("654321");
    await page.getByRole("button", { name: "Continue" }).click();
    // Back at the password form, empty, with the reason.
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
    await expect(page.locator("main form").getByRole("alert")).toHaveText(message);
    await expect(page.getByLabel("Password")).toHaveValue("");
    await page.getByLabel("Email").fill("nobody@example.invalid");
    await page.getByLabel("Password").fill(e2ePassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(codeField(page)).toBeFocused();
  }

  await page.getByRole("button", { name: "Back to sign-in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expect(page.getByLabel("Password")).toHaveValue("");
  await expect(page).toHaveURL(/\/login$/);
  await checkWidths(page, test.info(), "sign-in");
});

test("turn on, sign in with a code, a backup code and a remembered device, then turn off", async ({
  page,
  browser
}, testInfo) => {
  test.setTimeout(LONG_FLOW_TIMEOUT * 2);
  const email = accountEmail("m12b", testInfo);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page, email);
  await openPage(page, "/settings/account");

  // After Profile, before Email reminders (M12d) and Active sessions.
  const headings = await page.getByRole("heading", { level: 2 }).allTextContents();
  expect(headings.indexOf("Two-factor sign-in")).toBe(headings.indexOf("Profile") + 1);
  expect(headings.indexOf("Email reminders")).toBe(headings.indexOf("Two-factor sign-in") + 1);
  expect(headings.indexOf("Active sessions")).toBe(headings.indexOf("Email reminders") + 1);
  const card = page.locator('[aria-labelledby="two-factor-heading"]');
  await expect(card.getByText("Ask for a code from your phone when you sign in.")).toBeVisible();

  // Turn on: password, key and code, backup codes.
  const trigger = card.getByRole("button", { name: "Turn on" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Turn on two-factor sign-in" });
  await expect(dialog.getByText("Step 1 of 3.", { exact: false })).toBeVisible();
  await expect(dialog.getByLabel("Password")).toHaveAttribute("autocomplete", "current-password");
  await dialog.getByLabel("Password").fill("E2E-synthetic-wrong-000");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("That password isn't right.");
  // Closing before the code leaves it off; starting again works.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await dialog.getByLabel("Password").fill(e2ePassword);
  await dialog.getByRole("button", { name: "Continue" }).click();

  const link = dialog.getByRole("link", { name: "Open in authenticator app" });
  await expect(link).toHaveAttribute("href", /^otpauth:\/\/totp\/MBoard%20\(local\):/);
  const key = setupKeyOf((await link.getAttribute("href"))!);
  await expect(dialog.getByTestId("two-factor-setup-key")).toHaveText(
    key.match(/.{1,4}/g)!.join(" ")
  );
  const qr = dialog.getByRole("img", { name: /QR code/ });
  await expect(qr).toBeVisible();
  expect(await qr.evaluate((element) => element.tagName.toLowerCase())).toBe("svg");
  // On a phone the link and key come first, on a computer the QR code.
  const qrBox = (await qr.boundingBox())!;
  const linkBox = (await link.boundingBox())!;
  if (testInfo.project.name === "mobile") expect(linkBox.y).toBeLessThan(qrBox.y);
  else expect(qrBox.x).toBeLessThan(linkBox.x);
  await checkWidths(page, testInfo, "two-factor-setup");

  const setupCode = dialog.getByLabel("6-digit code");
  await expect(setupCode).toHaveAttribute("autocomplete", "one-time-code");
  await setupCode.fill("000000");
  await dialog.getByRole("button", { name: "Turn on" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "That code isn't right. Check the app and enter the current code."
  );
  const code = totpCode(key);
  await setupCode.fill(`${code.slice(0, 3)} ${code.slice(3)}`);
  await dialog.getByRole("button", { name: "Turn on" }).click();

  await expect(
    dialog.getByText("Two-factor sign-in is on. Your other devices were signed out.")
  ).toBeVisible();
  const list = dialog.getByTestId("backup-codes").getByRole("listitem");
  await expect(list).toHaveCount(10);
  const codes = await list.allTextContents();
  await expect(
    dialog.getByText("Each code works once. Keep them somewhere other than this phone.")
  ).toBeVisible();
  await checkWidths(page, testInfo, "two-factor-backup-codes");
  await dialog.getByRole("button", { name: "Copy" }).click();
  await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(codes[9]!);
  const downloading = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("mboard-backup-codes.txt");
  const file = await readFile((await download.path())!, "utf8");
  for (const backupCode of codes) expect(file).toContain(backupCode);
  const done = dialog.getByRole("button", { name: "Done" });
  await expect(done).toBeDisabled();
  await dialog.getByLabel("I saved my backup codes").check();
  await done.click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByText("Two-factor sign-in is on. Your other devices were signed out.")
  ).toBeVisible();
  await expect(page.getByTestId("backup-codes-remaining")).toHaveText("10 unused backup codes");
  await expect(page.getByTestId("session-row")).toHaveCount(1);

  // Sign in with an app code (typed with a space, sent with Enter).
  const appContext = await freshContext(browser, testInfo);
  const appPage = await appContext.newPage();
  await submitPassword(appPage, email);
  await expect(codeField(appPage)).toBeFocused();
  await expect(appPage).toHaveURL(/\/login$/);
  const signInCode = totpCode(key);
  await codeField(appPage).fill(`${signInCode.slice(0, 3)} ${signInCode.slice(3)}`);
  await appPage.keyboard.press("Enter");
  await expect(appPage).toHaveURL(/\/$/, { timeout: 60_000 });
  await appContext.close();

  // Sign in with a backup code.
  const backupContext = await freshContext(browser, testInfo);
  const backupPage = await backupContext.newPage();
  await submitPassword(backupPage, email);
  await backupPage.getByRole("button", { name: "Use a backup code" }).click();
  await backupPage.getByLabel("Backup code").fill(codes[0]!);
  await backupPage.getByRole("button", { name: "Continue" }).click();
  await expect(backupPage).toHaveURL(/\/$/, { timeout: 60_000 });
  await backupContext.close();

  // Remember this device: the next sign-in on it skips the code.
  const deviceContext = await freshContext(browser, testInfo);
  const devicePage = await deviceContext.newPage();
  await submitPassword(devicePage, email);
  await devicePage.getByLabel("Remember this device for 30 days").check();
  await codeField(devicePage).fill(totpCode(key));
  await devicePage.getByRole("button", { name: "Continue" }).click();
  await expect(devicePage).toHaveURL(/\/$/, { timeout: 60_000 });
  await deviceContext.clearCookies({ name: /session_token$/ });
  await signIn(devicePage, email);
  await deviceContext.close();

  // New backup codes (one was used).
  await openPage(page, "/settings/account");
  await expect(page.getByTestId("backup-codes-remaining")).toHaveText("9 unused backup codes");
  await page.getByRole("button", { name: "New backup codes" }).click();
  const renew = page.getByRole("dialog", { name: "New backup codes" });
  await renew.getByLabel("Password").fill(e2ePassword);
  await renew.getByRole("button", { name: "Create codes" }).click();
  const fresh = renew.getByTestId("backup-codes").getByRole("listitem");
  await expect(fresh).toHaveCount(10);
  expect(await fresh.allTextContents()).not.toContain(codes[1]);
  await renew.getByLabel("I saved my backup codes").check();
  await renew.getByRole("button", { name: "Done" }).click();
  await expect(renew).toBeHidden();
  await expect(
    page.getByText("New backup codes created. The old ones no longer work.")
  ).toBeVisible();
  await expect(page.getByTestId("backup-codes-remaining")).toHaveText("10 unused backup codes");

  // Turn off.
  await page.getByRole("button", { name: "Turn off" }).click();
  const off = page.getByRole("dialog", { name: "Turn off two-factor sign-in" });
  await off.getByLabel("Password").fill(e2ePassword);
  await off.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByText("Two-factor sign-in is off.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn on" })).toBeVisible();

  // Nothing of the setup was written to browser storage.
  const stored = await page.evaluate(() =>
    JSON.stringify({ ...localStorage, ...sessionStorage, url: location.href })
  );
  expect(stored).not.toContain(key);
  for (const backupCode of codes) expect(stored).not.toContain(backupCode);
});
