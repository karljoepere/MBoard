import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { syntheticCarDataArchive, syntheticPaddedVehiclePng } from "@mboard/integrations/testing";
import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";

import { readZip } from "../test/zip-reader";
import { accountEmail, e2ePassword, openPage, reviewScreenshot, signIn } from "./helpers";

// Milestone 11a: the Settings pages, change password, export, permanent vehicle deletion,
// Administration and the PWA basics (ADR-024). One synthetic member per project
// (`e2e-m11a-<project>`, see `seedSettingsFixtures`) has an "M2 Competition" and a "Synthetic sold
// car"; the tests run in order and build on each other. Every value and file is synthetic.

test.describe.configure({ mode: "serial" });

const storageState = join(
  tmpdir(),
  `mboard-e2e-m11a-${process.env.TEST_WORKER_INDEX ?? "main"}.json`
);
test.use({ storageState });

const SECTIONS = [
  ["/settings/account", "Account"],
  ["/settings/garage", "My Garage"],
  ["/settings/bmw", "BMW CarData"],
  ["/settings/data", "Data & storage"]
] as const;

async function freshContext(browser: Browser, testInfo: TestInfo) {
  const baseURL = testInfo.project.use.baseURL;
  if (!baseURL) throw new Error("The Playwright baseURL is not configured.");
  return browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
}

test.beforeAll(async ({ browser }, testInfo) => {
  const context = await freshContext(browser, testInfo);
  const page = await context.newPage();
  await signIn(page, accountEmail("m11a", testInfo));
  // The first vehicle gets its factory image through the ordinary archive import (idempotent).
  const origin = new URL(page.url()).origin;
  const list = (await (await page.request.get("/api/v1/vehicles")).json()) as {
    data: Array<{ id: string; model: string }>;
  };
  const car = list.data.find(({ model }) => model === "M2 Competition");
  const imported = await page.request.post(
    `/api/v1/vehicles/${car?.id}/factory-specification/import?mode=apply`,
    {
      headers: { origin },
      multipart: {
        file: {
          name: "synthetic-archive.zip",
          mimeType: "application/zip",
          buffer: Buffer.from(
            await syntheticCarDataArchive({ image: await syntheticPaddedVehiclePng() })
          )
        }
      }
    }
  );
  expect(imported.status()).toBe(200);
  await context.storageState({ path: storageState });
  await context.close();
});

const isMobile = (testInfo: TestInfo) => testInfo.project.name === "mobile";

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(dimensions.scrollWidth, `${label} overflowed`).toBeLessThanOrEqual(dimensions.clientWidth);
}

/** The project width, then 320 px on phones or 768 and 1024 px on desktop. */
async function checkWidths(
  page: Page,
  testInfo: TestInfo,
  label: string,
  options: { fullPage?: boolean } = {}
) {
  await expectNoHorizontalOverflow(page, `${testInfo.project.name} ${label}`);
  await reviewScreenshot(page, `m11a-${label}-${testInfo.project.name}`, options);
  const original = page.viewportSize();
  if (!original) return;
  for (const width of isMobile(testInfo) ? [320] : [768, 1024]) {
    await page.setViewportSize({ width, height: original.height });
    await expectNoHorizontalOverflow(page, `${width}px ${label}`);
    await reviewScreenshot(page, `m11a-${label}-${width}`, options);
  }
  await page.setViewportSize(original);
}

test("Settings opens on Account on desktop and as a list on phones", async ({ page }, testInfo) => {
  await openPage(page, "/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await expect(page.getByText("Deferred settings")).toHaveCount(0);
  const sections = page.getByRole("navigation", { name: "Settings sections" });
  const list = page.getByRole("navigation", { name: "Settings", exact: true });
  const profile = page.getByRole("heading", { level: 2, name: "Profile" });

  if (!isMobile(testInfo)) {
    await expect(list).toBeHidden();
    await expect(sections.getByRole("link")).toHaveText(SECTIONS.map(([, label]) => label));
    await expect(sections.getByRole("link", { name: "Account" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(profile).toBeVisible();
    await expect(page.getByText(accountEmail("m11a", testInfo)).first()).toBeVisible();
    // The Account section is rendered once.
    await expect(page.getByRole("button", { name: "Change password" })).toHaveCount(1);
    await checkWidths(page, testInfo, "settings-index");

    await sections.getByRole("link", { name: "My Garage" }).click();
    await expect(page).toHaveURL(/\/settings\/garage$/);
    await expect(page.getByRole("heading", { level: 1, name: "My Garage" })).toBeVisible();
    await expect(sections.getByRole("link", { name: "My Garage" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    // The app's own navigation keeps Settings highlighted on every Settings page.
    await expect(
      page.locator("aside").getByRole("link", { name: "Settings", exact: true })
    ).toHaveAttribute("aria-current", "page");
    return;
  }

  await expect(sections).toBeHidden();
  await expect(profile).toBeHidden();
  const rows = list.getByRole("link");
  await expect(rows).toHaveText([
    /^Account\s*Password, sessions$/,
    /^My Garage\s*2 vehicles$/,
    /^BMW CarData\s*Not set up$/,
    /^Data & storage\s*Less than 1 MB used$/
  ]);
  for (const row of await rows.all())
    expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await checkWidths(page, testInfo, "settings-list");

  await rows.filter({ hasText: "Data & storage" }).click();
  await expect(page).toHaveURL(/\/settings\/data$/);
  await expect(page.getByRole("heading", { level: 1, name: "Data & storage" })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(rows).toHaveCount(4);
});

test("every section page fits, and unknown or administrator pages don't exist for a member", async ({
  page
}, testInfo) => {
  for (const [path, title] of SECTIONS) {
    await openPage(page, path);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    await expect(page.getByRole("link", { name: "Administration" })).toHaveCount(0);
    if (path === "/settings/account")
      await expect(page.getByText("This device").first()).toBeVisible();
    await checkWidths(page, testInfo, `settings-${path.split("/").at(-1)}`);
  }
  for (const path of ["/settings/admin", "/settings/unknown"]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
    await expect(page.getByRole("heading", { level: 1, name: "Route not found" })).toBeVisible();
  }
  expect((await page.request.get("/api/v1/admin/overview")).status()).toBe(404);
});

test("the garage shows a vehicle's factory image, small and mirrored", async ({ page }) => {
  await openPage(page, "/settings/garage");
  const image = page.getByTestId("vehicle-image");
  await expect(image).toHaveCount(1);
  await expect(image).toHaveAttribute("alt", "");
  await expect(image).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
  await expect
    .poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  const box = await image.boundingBox();
  const heading = await page.getByRole("heading", { name: "M2 Competition" }).boundingBox();
  expect(box?.height ?? 0).toBeLessThanOrEqual(73);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual((heading?.y ?? 0) + 1);
});

test("Data & storage shows usage and downloads everything as one ZIP", async ({ page }) => {
  await openPage(page, "/settings/data");
  // The synthetic factory image is the only file; the E2E document quota is 3 MB.
  await expect(page.getByTestId("storage-documents")).toContainText("Less than 1 MB of 3 MB");
  await expect(page.getByTestId("storage-gallery")).toContainText("0 MB of 500 MB");
  await expect(page.getByText("No archived vehicles.")).toBeVisible();

  const downloading = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download ZIP" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^MBoard export \d{4}-\d{2}-\d{2}\.zip$/);
  await expect(page.getByText("Your download has started.")).toBeVisible();
  const entries = readZip(await readFile(await download.path()));
  const manifest = JSON.parse(
    entries.find(({ path }) => path === "manifest.json")?.data.toString("utf8") ?? "null"
  ) as { vehicles: Array<{ model: string }>; files: number; missingFiles: unknown[] };
  expect(manifest.vehicles.map(({ model }) => model).sort()).toEqual([
    "M2 Competition",
    "Synthetic sold car"
  ]);
  expect(manifest.files).toBe(1);
  expect(manifest.missingFiles).toEqual([]);
  expect(entries.some(({ path }) => path.startsWith("files/factory/M2 Competition/"))).toBe(true);
});

test("an archived vehicle is deleted permanently after typing its model", async ({
  page
}, testInfo) => {
  await openPage(page, "/settings/garage");
  const sold = page
    .getByRole("heading", { name: "Synthetic sold car", exact: true })
    .locator("xpath=ancestor::section[1]");
  page.once("dialog", (dialog) => void dialog.accept());
  await sold.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(sold.getByText("Archived", { exact: true })).toBeVisible();

  await openPage(page, "/settings/data");
  const row = page.getByTestId("archived-vehicle");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Synthetic sold car");
  const trigger = row.getByRole("button", { name: "Delete permanently: Synthetic sold car" });
  const dialog = page.getByRole("dialog", { name: "Delete Synthetic sold car permanently?" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toContainText("1 service event");
  await expect(dialog).toContainText(/1 expense \(.*120\.50.* recorded\)/);
  await expect(dialog).toContainText("1 odometer reading");
  await expect(dialog.getByRole("link", { name: "Download ZIP" })).toBeVisible();
  const confirm = dialog.getByRole("button", { name: "Delete permanently" });
  const field = dialog.getByLabel("Type Synthetic sold car to confirm");
  await expect(confirm).toBeDisabled();
  await field.fill("Synthetic sold");
  await expect(confirm).toBeDisabled();
  await checkWidths(page, testInfo, "settings-delete-dialog");

  // Escape and Cancel return the focus to the row's button.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(field).toHaveValue("");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();

  await page.keyboard.press("Enter");
  await field.fill(" synthetic SOLD car ");
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("No archived vehicles.")).toBeVisible();
  const list = (await (await page.request.get("/api/v1/vehicles")).json()) as {
    data: Array<{ model: string }>;
  };
  expect(list.data.map(({ model }) => model)).toEqual(["M2 Competition"]);
  await openPage(page, "/settings/garage");
  await expect(page.getByRole("heading", { level: 3 })).toHaveText(["M2 Competition"]);
  await expect(page.getByTestId("vehicle-image")).toHaveCount(1);
});

test("another session can be signed out from the list", async ({ page, browser }, testInfo) => {
  const other = await freshContext(browser, testInfo);
  const otherPage = await other.newPage();
  await signIn(otherPage, accountEmail("m11a", testInfo));
  await openPage(page, "/settings/account");
  const rows = page.getByTestId("session-row");
  await expect(rows.filter({ hasText: "This device" })).toHaveCount(1);
  const others = rows.filter({ hasNotText: "This device" });
  await expect(others).toHaveCount(1);
  // One compact line per session: never taller than its 44 px button plus padding.
  expect((await others.boundingBox())?.height ?? 0).toBeLessThanOrEqual(64);
  await others.getByRole("button", { name: /^Sign out/ }).click();
  await expect(others).toHaveCount(0);
  await expect(rows).toHaveCount(1);
  await otherPage.goto("/settings");
  await expect(otherPage).toHaveURL(/\/login$/);
  await other.close();
});

test.describe("with an own account", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the password is changed, other sessions end and the new one signs in", async ({
    page,
    browser
  }, testInfo) => {
    const email = accountEmail("m11a-password", testInfo);
    const replacement = "E2E-synthetic-changed-456";
    const other = await freshContext(browser, testInfo);
    const otherPage = await other.newPage();
    await signIn(otherPage, email);
    await signIn(page, email);
    await openPage(page, "/settings/account");
    await expect(page.getByTestId("session-row")).toHaveCount(2);
    const trigger = page.getByRole("button", { name: "Change password" });
    const dialog = page.getByRole("dialog", { name: "Change password" });
    const submit = dialog.getByRole("button", { name: "Change password" });
    const current = dialog.getByLabel("Current password");
    const next = dialog.getByLabel("New password", { exact: true });
    const repeat = dialog.getByLabel("Confirm new password");

    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(current).toHaveAttribute("autocomplete", "current-password");
    for (const field of [next, repeat])
      await expect(field).toHaveAttribute("autocomplete", "new-password");
    for (const field of [current, next, repeat])
      await expect(field).toHaveAttribute("type", "password");
    await checkWidths(page, testInfo, "settings-change-password");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();

    await page.keyboard.press("Enter");
    await current.fill(e2ePassword);
    await next.fill(replacement);
    await repeat.fill(`${replacement}x`);
    await submit.click();
    await expect(dialog.getByRole("alert")).toHaveText("The new passwords don't match.");
    // The refusals are fulfilled here, because the real endpoint allows three tries per ten
    // seconds; auth.integration.test.ts covers the real ones.
    const pattern = "**/api/auth/change-password";
    for (const [status, code, message] of [
      [400, "INVALID_PASSWORD", "Your current password is incorrect."],
      [429, undefined, "Too many attempts. Try again later."]
    ] as const) {
      await page.route(pattern, (route) =>
        route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ code }) })
      );
      await repeat.fill(replacement);
      await submit.click();
      await expect(dialog.getByRole("alert")).toHaveText(message);
      await page.unroute(pattern);
    }

    await submit.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Password changed. Other sessions were signed out.")).toBeVisible();
    await expect(page.getByTestId("session-row")).toHaveCount(1);
    await expect(page.getByTestId("session-row")).toContainText("This device");
    await otherPage.goto("/settings");
    await expect(otherPage).toHaveURL(/\/login$/);
    await signIn(otherPage, email, replacement);
    await other.close();
  });

  test("an administrator sees operational metadata and real health values", async ({
    page
  }, testInfo) => {
    const email = accountEmail("m11a-admin", testInfo);
    await signIn(page, email);
    await openPage(page, "/settings");
    const nav = page.getByRole("navigation", {
      name: isMobile(testInfo) ? "Settings" : "Settings sections",
      exact: true
    });
    const link = nav.getByRole("link", { name: /^Administration/ });
    if (isMobile(testInfo)) await expect(link).toContainText("Users, invitations, health");
    await link.click();
    await expect(page.getByRole("heading", { level: 1, name: "Administration" })).toBeVisible();
    const own = page.getByTestId("admin-user").filter({ hasText: email });
    await expect(own).toContainText("Administrator · Admitted");
    await expect(own).toContainText("0 MB");
    const member = page
      .getByTestId("admin-user")
      .filter({ hasText: accountEmail("m11a", testInfo) });
    await expect(member).toContainText("Member · Admitted");
    const main = page.getByRole("main");
    await expect(main).toContainText("0019_m11a_settings");
    await expect(main).toContainText("Reachable");
    await expect(main).toContainText("Development capture");
    await expect(main).toContainText("Not configured");
    // Never another owner's vehicles.
    await expect(main).not.toContainText(/M2 Competition|Synthetic sold car|WBSYNTH/);
    // The run's many synthetic accounts make the full page too long for one picture.
    await checkWidths(page, testInfo, "settings-admin", { fullPage: false });
    await page.getByRole("heading", { level: 2, name: "Health" }).scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 2_000);
    await reviewScreenshot(page, `m11a-settings-admin-health-${testInfo.project.name}`, {
      fullPage: false
    });
  });

  test("the manifest and icons need no session; protected pages still do", async ({ page }) => {
    await page.goto("/login");
    const link = page.locator('head link[rel="manifest"]');
    await expect(link).toHaveCount(1);
    await expect(page.locator('head meta[name="theme-color"]')).toHaveAttribute(
      "content",
      /^#0d0f13$/i
    );
    await expect(page.locator('head meta[name="apple-mobile-web-app-title"]')).toHaveAttribute(
      "content",
      "MBoard"
    );
    const manifest = await page.request.get((await link.getAttribute("href")) ?? "");
    expect(manifest.status()).toBe(200);
    expect(manifest.headers()["content-type"]).toContain("application/manifest+json");
    const { icons } = (await manifest.json()) as { icons: Array<{ src: string }> };
    const linked = await page
      .locator('head link[rel~="icon"], head link[rel="apple-touch-icon"]')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute("href") ?? ""));
    expect(linked.some((href) => href.includes("apple-touch-icon"))).toBe(true);
    expect(linked.some((href) => href.includes("favicon.ico"))).toBe(true);
    expect(linked.some((href) => href.includes("icon.svg"))).toBe(true);
    for (const src of [...icons.map((icon) => icon.src), ...linked]) {
      const icon = await page.request.get(src, { maxRedirects: 0 });
      expect(icon.status(), src).toBe(200);
      expect(icon.headers()["content-type"], src).toMatch(/^image\//);
    }
    for (const path of ["/settings", "/settings/data", "/settings/admin"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login$/);
    }
    expect((await page.request.get("/api/v1/export")).status()).toBe(401);
    expect((await page.request.get("/api/v1/admin/overview")).status()).toBe(401);
    // No service worker (ADR-024).
    expect(
      await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)
    ).toBe(0);
  });
});
