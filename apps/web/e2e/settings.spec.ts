import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  imageAlphaSamples,
  syntheticCarDataArchive,
  syntheticPaddedVehiclePng
} from "@mboard/integrations/testing";
import { expect, test, type Browser, type Locator, type Page, type TestInfo } from "./fixtures";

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
  ["/settings/data", "Data & storage"],
  ["/settings/sharing", "Sharing"],
  ["/settings/help", "Help"]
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
    /^Data & storage\s*Less than 1 MB used$/,
    /^Sharing\s*No active links$/,
    /^Help\s*How MBoard works$/
  ]);
  for (const row of await rows.all())
    expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await checkWidths(page, testInfo, "settings-list");

  await rows.filter({ hasText: "Data & storage" }).click();
  await expect(page).toHaveURL(/\/settings\/data$/);
  await expect(page.getByRole("heading", { level: 1, name: "Data & storage" })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(rows).toHaveCount(6);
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

/** The section column: at most 960 px, directly beside the section list (32 px gap). */
async function expectSectionCapped(page: Page, label: string) {
  const list = await page.getByRole("navigation", { name: "Settings sections" }).boundingBox();
  const column = await page.getByTestId("settings-section").filter({ visible: true }).boundingBox();
  expect(column?.width, label).toBe(960);
  expect((column?.x ?? 0) - ((list?.x ?? 0) + (list?.width ?? 0)), label).toBe(32);
}

test("on a wide screen a section is at most 960 px wide, beside the list", async ({
  page
}, testInfo) => {
  test.skip(isMobile(testInfo), "Phones have no section list beside the section.");
  await page.setViewportSize({ width: 1920, height: 1080 });
  for (const path of ["/settings", ...SECTIONS.map(([section]) => section)]) {
    await openPage(page, path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectSectionCapped(page, path);
    await expectNoHorizontalOverflow(page, `1920px ${path}`);
    if (path === "/settings" || path === "/settings/account")
      await expect(page.getByText("This device").first()).toBeVisible();
    await reviewScreenshot(page, `m11a-settings-${path.split("/")[2] ?? "index"}-1920`);
  }
});

test("the section list stands beside a section only from 1024 px", async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), "The widths between the phone and the desktop layout.");
  const list = page.getByRole("navigation", { name: "Settings", exact: true });
  const sections = page.getByRole("navigation", { name: "Settings sections" });
  const back = page.getByRole("main").getByRole("link", { name: "Settings", exact: true });
  const column = page.getByTestId("settings-section");
  const box = async (locator: Locator) => {
    const measured = await locator.boundingBox();
    if (!measured) throw new Error("The element has no size.");
    return measured;
  };

  for (const width of [768, 1023, 1024]) {
    const twoColumns = width >= 1024;
    await page.setViewportSize({ width, height: 900 });

    await openPage(page, "/settings");
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    await expect(list).toBeVisible({ visible: !twoColumns });
    await expect(sections).toBeVisible({ visible: twoColumns });
    await expect(column).toBeVisible({ visible: twoColumns });
    // Each panel is in the document once, shown or not.
    await expect(column).toHaveCount(1);
    if (twoColumns)
      await expect(sections.getByRole("link", { name: "Account" })).toHaveAttribute(
        "aria-current",
        "page"
      );
    else
      await expect(list.getByRole("link")).toHaveText([
        /^Account\s*Password, sessions$/,
        /^My Garage\s*2 vehicles$/,
        /^BMW CarData\s*Not set up$/,
        /^Data & storage\s*Less than 1 MB used$/,
        /^Sharing\s*No active links$/,
        /^Help\s*How MBoard works$/
      ]);
    await expectNoHorizontalOverflow(page, `${width}px /settings`);

    for (const [path, title] of SECTIONS) {
      const label = `${width}px ${path}`;
      await openPage(page, path);
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
      await expect(back).toBeVisible({ visible: !twoColumns });
      await expect(sections).toBeVisible({ visible: twoColumns });
      await expect(column).toHaveCount(1);
      const section = await box(column);
      // The page header spans all the width that a page has.
      const header = await box(page.getByRole("main").locator("header").first());
      if (twoColumns) {
        const nav = await box(sections);
        expect(section.x, label).toBeGreaterThan(nav.x + nav.width);
        expect(section.y, label).toBe(nav.y);
      } else {
        expect(section.x, label).toBe(header.x);
        expect(section.width, label).toBe(header.width);
      }
      if (width === 768) expect(section.width, label).toBeGreaterThanOrEqual(400);
      await expectNoHorizontalOverflow(page, label);
    }

    const admin = await page.goto("/settings/admin");
    expect(admin?.status(), `${width}px /settings/admin`).toBe(404);
  }

  // The link back leads to the list.
  await page.setViewportSize({ width: 768, height: 900 });
  await openPage(page, "/settings/garage");
  await back.click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(list).toBeVisible();
});

/** Kilometres, Measured at and Add reading: inside their card, and nothing cut off. */
async function odometerControls(card: Locator, label: string) {
  const frame = await card.boundingBox();
  const boxes = [];
  for (const control of [
    card.getByLabel("Kilometres"),
    card.getByLabel("Measured at"),
    card.getByRole("button", { name: "Add reading" })
  ]) {
    const box = await control.boundingBox();
    if (!box || !frame) throw new Error(`${label}: the odometer controls have no size.`);
    expect(box.x, label).toBeGreaterThanOrEqual(frame.x);
    expect(box.x + box.width, label).toBeLessThanOrEqual(frame.x + frame.width);
    expect(await control.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    boxes.push(box);
  }
  return boxes;
}

test("the odometer controls fit one row on a wide screen and wrap below it", async ({
  page
}, testInfo) => {
  await openPage(page, "/settings/garage");
  const card = page
    .getByRole("heading", { name: "M2 Competition", exact: true })
    .locator("xpath=ancestor::section[1]");
  const original = page.viewportSize();
  if (!isMobile(testInfo)) {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const bottoms = (await odometerControls(card, "1920px")).map(({ y, height }) => y + height);
    expect(Math.max(...bottoms) - Math.min(...bottoms)).toBeLessThanOrEqual(1);
  }
  for (const width of [1024, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const tops = (await odometerControls(card, `${width}px`)).map(({ y }) => y);
    // One control per line, in order.
    expect(tops, `${width}px`).toEqual([...tops].sort((a, b) => a - b));
    expect(new Set(tops).size, `${width}px`).toBe(3);
    await expectNoHorizontalOverflow(page, `${width}px garage`);
  }
  if (original) await page.setViewportSize(original);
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
  const device = rows.filter({ hasText: "This device" });
  await expect(device).toHaveCount(1);
  // The phone project is Chromium that says it is an iPhone.
  const label = isMobile(testInfo) ? "Safari on iPhone" : /^Chrome on (Windows|macOS|Linux)$/;
  await expect(rows.getByText(label)).toHaveCount(2);
  await expect(device).toHaveAttribute("title", await page.evaluate(() => navigator.userAgent));
  await expect(page.getByText(/Mozilla/)).toHaveCount(0);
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
    await expect(own).toContainText("Last sign-in");
    // Who has never signed in is said without the "Last sign-in" label.
    const idle = page
      .getByTestId("admin-user")
      .filter({ hasText: accountEmail("m11a-idle", testInfo) });
    await expect(idle.getByText("No active session", { exact: true })).toBeVisible();
    await expect(idle).not.toContainText("Last sign-in");
    await expect(
      page.getByText(
        "Invite someone by email. The link is shown only once and expires after 7 days."
      )
    ).toBeVisible();
    const main = page.getByRole("main");
    await expect(main).toContainText("0027_m12i_vehicle_image_source");
    await expect(main).toContainText("Reachable");
    await expect(main).toContainText("Development capture");
    // M12a: the E2E run has no backup job and no worker heartbeat.
    await expect(page.getByTestId("health-backups")).toContainText("No backup yet");
    await expect(page.getByTestId("health-worker")).toContainText(/Not seen yet|Running · seen/);
    // M12d: the E2E run starts no worker, so there is no reminder run (integration tests cover those).
    await expect(page.getByTestId("health-reminder-emails")).toContainText("Not run yet");
    // M12f: the data alarm is one line of its own, also checked by the worker only.
    await expect(page.getByTestId("health-data-alarm")).toContainText("Not checked yet");
    // Never another owner's vehicles.
    await expect(main).not.toContainText(/M2 Competition|Synthetic sold car|WBSYNTH/);
    // The run's many synthetic accounts make the full page too long for one picture.
    await checkWidths(page, testInfo, "settings-admin", { fullPage: false });
    if (!isMobile(testInfo)) {
      const original = page.viewportSize();
      await page.setViewportSize({ width: 1920, height: 1080 });
      await expectSectionCapped(page, "/settings/admin");
      await reviewScreenshot(page, "m11a-settings-admin-1920", { fullPage: false });
      if (original) await page.setViewportSize(original);
    }
    await page.getByRole("heading", { level: 2, name: "Health" }).scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 2_000);
    await reviewScreenshot(page, `m11a-settings-admin-health-${testInfo.project.name}`, {
      fullPage: false
    });
  });

  test("invitations are issued one after another without a reload", async ({ page }, testInfo) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(error.message));
    await signIn(page, accountEmail("m11a-admin", testInfo));
    await openPage(page, "/settings/admin");
    const email = page.getByLabel("Recipient email");
    const issue = page.getByRole("button", { name: "Issue 7-day invitation" });
    const card = page
      .getByRole("heading", { level: 2, name: "Invitations" })
      .locator("xpath=ancestor::section[1]");
    for (const index of [1, 2]) {
      // A retry of this test must not meet the rows of the attempt before it.
      const recipient = `e2e-invited-${testInfo.project.name}-${testInfo.retry}-${index}@example.invalid`;
      await email.fill(recipient);
      await issue.click();
      const status = card.getByRole("status");
      await expect(status).toContainText("Copy this link now");
      await expect(status).toContainText(
        `/accept-invitation?email=${encodeURIComponent(recipient)}&token=`
      );
      await expect(email).toHaveValue("");
      await expect(card.getByRole("listitem").filter({ hasText: recipient })).toContainText(
        "Active"
      );
      await expect(issue).toBeEnabled();
    }
    expect(problems).toEqual([]);
  });

  test("a failed invitation request shows the error and can be repeated", async ({
    page
  }, testInfo) => {
    await signIn(page, accountEmail("m11a-admin", testInfo));
    await openPage(page, "/settings/admin");
    const issue = page.getByRole("button", { name: "Issue 7-day invitation" });
    const error = page.getByText("Invitation could not be issued.");
    await page.getByLabel("Recipient email").fill("e2e-never-invited@example.invalid");
    for (const fail of [
      { name: "no connection", status: null },
      { name: "an answer that isn't JSON", status: 502 }
    ]) {
      await page.route("**/api/v1/invitations", (route) =>
        fail.status === null
          ? route.abort()
          : route.fulfill({ status: fail.status, contentType: "text/html", body: "<h1>Bad</h1>" })
      );
      await issue.click();
      await expect(error, fail.name).toBeVisible();
      await expect(issue, fail.name).toBeEnabled();
      await page.unroute("**/api/v1/invitations");
    }
  });

  test("the manifest and icons need no session; protected pages still do", async ({
    page
  }, testInfo) => {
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
    const { icons } = (await manifest.json()) as {
      icons: Array<{ src: string; sizes: string; purpose: string }>;
    };
    expect(icons.map(({ src, sizes, purpose }) => [src, sizes, purpose])).toEqual([
      ["/icon-192.png", "192x192", "any"],
      ["/icon-512.png", "512x512", "any"],
      ["/icon-maskable-512.png", "512x512", "maskable"]
    ]);
    // The installed app's icons are the committed files, on the dark tile; the tab's are not.
    for (const { src } of icons) {
      const served = await (await page.request.get(src)).body();
      const committed = await readFile(join(testInfo.project.testDir, "../public", src));
      expect(served.equals(committed), src).toBe(true);
      expect((await imageAlphaSamples(served)).corner, src).toBe(255);
    }
    const favicon = await page.request.get("/favicon.ico");
    expect(favicon.status()).toBe(200);
    expect(favicon.headers()["content-type"]).toBe("image/x-icon");
    expect((await favicon.body()).length).toBeGreaterThan(0);
    expect(await (await page.request.get("/icon.svg")).text()).not.toContain("#0d0f13");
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
