import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  syntheticCarDataArchive,
  syntheticJpegWithExifDates,
  syntheticPaddedVehiclePng,
  syntheticPdf
} from "@mboard/integrations/testing";
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
  type TestInfo
} from "@playwright/test";

import {
  LONG_FLOW_TIMEOUT,
  accountEmail,
  columnCount,
  expectFlowingColumns,
  openPage,
  reloadPage,
  reviewScreenshot,
  signIn
} from "./helpers";

// Milestone 11b: guest links (ADR-025). One synthetic owner per project (`e2e-m11b-<project>`, see
// `seedGuestFixtures`) has a car with records in every section, a second car and an expired link;
// the spec adds a factory image, an album and an invoice. The tests run in order and build on
// each other. Guests open links in fresh browser contexts. Every value and file is synthetic.

test.describe.configure({ mode: "serial" });

const storageState = join(
  tmpdir(),
  `mboard-e2e-m11b-${process.env.TEST_WORKER_INDEX ?? "main"}.json`
);
test.use({ storageState });

const CAR = "M2 Competition";
const VIN = "WBSYNTH0000000001";
const NEUTRAL = "This link has expired or isn't valid.";
const isMobile = (testInfo: TestInfo) => testInfo.project.name === "mobile";

/** The links the tests share, as the owner copied them. */
const links: Record<string, string> = {};

function freshContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({ storageState: { cookies: [], origins: [] } });
}

test.beforeAll(async ({ browser }, testInfo) => {
  test.setTimeout(LONG_FLOW_TIMEOUT);
  const context = await freshContext(browser);
  const page = await context.newPage();
  await signIn(page, accountEmail("m11b", testInfo));
  const headers = { origin: new URL(page.url()).origin };
  const vehicles = (await (await page.request.get("/api/v1/vehicles")).json()) as {
    data: Array<{ id: string; model: string }>;
  };
  const car = vehicles.data.find(({ model }) => model === CAR);
  const api = `/api/v1/vehicles/${car?.id}`;
  const post = async (path: string, options: Parameters<typeof page.request.post>[1]) => {
    const response = await page.request.post(`${api}/${path}`, { ...options, headers });
    expect(response.ok(), path).toBe(true);
    return ((await response.json()) as { data: { id: string } }).data;
  };
  await post("factory-specification/import?mode=apply", {
    multipart: {
      file: {
        name: "synthetic-archive.zip",
        mimeType: "application/zip",
        buffer: Buffer.from(
          await syntheticCarDataArchive({ image: await syntheticPaddedVehiclePng() })
        )
      }
    }
  });
  const album = await post("gallery/albums", { data: { name: "Synthetic sale photos" } });
  for (const [index, colour] of [
    { r: 220, g: 120, b: 30 },
    { r: 30, g: 150, b: 220 },
    { r: 90, g: 200, b: 90 }
  ].entries())
    await post("gallery/photos", {
      multipart: {
        albumId: album.id,
        file: {
          name: `Photo ${index}.jpg`,
          mimeType: "image/jpeg",
          buffer: Buffer.from(
            await syntheticJpegWithExifDates({
              // The newest photo, shown first, is the one with a place.
              dateTimeOriginal: `2026:01:0${3 - index} 12:00:00`,
              gps: index === 0 ? { latitude: 58.38, longitude: 26.722 } : false,
              width: index === 1 ? 600 : 1200,
              height: 900,
              colour
            })
          )
        }
      }
    });
  const events = (await (await page.request.get(`${api}/service-events`)).json()) as {
    data: Array<{ id: string; workItems: Array<{ description: string }> }>;
  };
  const invoiced = events.data.find(({ workItems }) =>
    workItems.some(({ description }) => description === "Synthetic oil service")
  );
  await post("attachments", {
    multipart: {
      target: "service_event",
      targetId: invoiced?.id ?? "",
      file: {
        name: "Synthetic invoice.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from(syntheticPdf())
      }
    }
  });
  await context.storageState({ path: storageState });
  await context.close();
});

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(dimensions.scrollWidth, `${label} overflowed`).toBeLessThanOrEqual(dimensions.clientWidth);
}

/** The project width, then 320 px on phones or 768 px on desktop. */
async function checkWidths(page: Page, testInfo: TestInfo, label: string) {
  await expectNoHorizontalOverflow(page, `${testInfo.project.name} ${label}`);
  await reviewScreenshot(page, `m11b-${label}-${testInfo.project.name}`);
  const original = page.viewportSize();
  if (!original) return;
  const width = isMobile(testInfo) ? 320 : 768;
  await page.setViewportSize({ width, height: original.height });
  await expectNoHorizontalOverflow(page, `${width}px ${label}`);
  await reviewScreenshot(page, `m11b-${label}-${width}`);
  await page.setViewportSize(original);
}

const newLink = (page: Page) => page.getByRole("button", { name: "New share link" });
const row = (page: Page, name: string) =>
  page.getByTestId("guest-link").filter({ has: page.getByText(name, { exact: true }) });

async function openSharing(page: Page) {
  await openPage(page, "/settings/sharing");
  await expect(page.getByRole("heading", { level: 1, name: "Sharing" })).toBeVisible();
}

/** Submits the dialog and returns the link it shows. */
async function createdLink(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Create link" }).click();
  const field = page.getByRole("dialog", { name: "Your share link" }).getByLabel("Link");
  await expect(field).toHaveValue(/\/share\/[A-Za-z0-9_-]{43}$/);
  return field.inputValue();
}

/** A guest's page that fails the test on script errors, CSP refusals and other origins. */
async function guestPage(context: BrowserContext, problems: string[]): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    const base = page.url() === "about:blank" ? null : new URL(page.url()).origin;
    if (base !== null && url.protocol !== "data:" && url.origin !== base)
      problems.push(`requested ${url.origin}`);
    if (url.pathname.startsWith("/api/")) problems.push(`requested ${url.pathname}`);
  });
  return page;
}

async function expectNeutral(page: Page) {
  await expect(page.getByRole("heading", { level: 1, name: NEUTRAL })).toBeVisible();
  await expect(page.getByText(CAR)).toHaveCount(0);
}

const section = (page: Page, key: string) => page.getByTestId(`guest-${key}`);

test("an expired link shows the neutral page and can be removed from the list", async ({
  page,
  browser
}, testInfo) => {
  const context = await freshContext(browser);
  const guest = await context.newPage();
  // Seeded with this known secret, two days ago for one day.
  const response = await guest.goto(`/share/e2e-expired-${testInfo.project.name}`);
  expect(response?.status()).toBe(404);
  await expectNeutral(guest);
  await reviewScreenshot(guest, `m11b-neutral-${testInfo.project.name}`);
  // Without any link it's the same.
  expect((await guest.goto("/share"))?.status()).toBe(404);
  await expectNeutral(guest);
  await context.close();

  await openSharing(page);
  await expect(row(page, "Synthetic old buyer")).toContainText("Expired");
  await row(page, "Synthetic old buyer")
    .getByRole("button", { name: /^Remove/ })
    .click();
  await page.getByRole("button", { name: "Remove from list" }).click();
  await expect(page.getByText("No share links yet.")).toBeVisible();
  await expect(
    page.getByText("Create a read-only link to show your car to a buyer or a friend.")
  ).toBeVisible();
  await checkWidths(page, testInfo, "sharing-empty");
});

/**
 * M11b follow-up: the maintenance, issue and modification cards in two columns at desktop width
 * and one at phone widths; the deciding due line; issues before tasks; "More" only for text that
 * overflows its two lines; "Original part kept" only for Yes; flowing factory fact groups.
 */
async function expectGuestCards(guest: Page, testInfo: TestInfo) {
  const services = section(guest, "maintenance").getByTestId("guest-service");
  const items = section(guest, "maintenance").getByTestId("guest-action-item");
  const modifications = section(guest, "modifications").getByTestId("guest-modification");
  const factGroups = section(guest, "factory").getByTestId("guest-fact-group");
  await expect(services).toHaveCount(2);
  await expect(items).toHaveCount(4);
  await expect(modifications).toHaveCount(3);

  // Overdue first; one main line, the overdue time dimension of the dual interval.
  const brakeFluid = services.first();
  await expect(brakeFluid).toContainText("Brake fluid");
  await expect(brakeFluid.getByTestId("due-status")).toContainText("Overdue");
  await expect(brakeFluid.getByRole("progressbar")).toBeVisible();
  await expect(brakeFluid.getByTestId("guest-service-main")).toHaveText(
    /^Next by 23 Sept? 2026 · [\d,]+ days? overdue$/
  );
  await expect(brakeFluid).not.toContainText("Next at 88,500 km");
  await expect(brakeFluid).toContainText(/Last: 23 Sept? 2025 · 68,500 km · user-entered baseline/);

  // Issues first, then tasks, each by priority.
  const titles = await items.evaluateAll((cards) =>
    cards.map((card) => card.querySelector("p")?.textContent ?? "")
  );
  expect(titles).toEqual([
    "Synthetic brake squeal",
    "Synthetic oil leak",
    "Synthetic detailing",
    "Synthetic wheel alignment"
  ]);

  // Only "Synthetic exhaust" kept its original part.
  await expect(modifications.filter({ hasText: "Original part kept" })).toHaveCount(1);
  await expect(
    modifications.filter({ hasText: "Synthetic exhaust" }).getByText("Original part kept")
  ).toBeVisible();
  await expect(
    modifications.filter({ hasText: "Synthetic intake" }).getByText("Fitted before ownership")
  ).toBeVisible();

  const desktop = !isMobile(testInfo);
  for (const cards of [services, items, modifications])
    expect(await columnCount(cards)).toBe(desktop ? 2 : 1);
  await expectFlowingColumns(factGroups, desktop ? 2 : 1);
  await expectClamped(guest);

  const original = guest.viewportSize();
  if (!original) return;
  await guest.setViewportSize({ width: 320, height: original.height });
  for (const cards of [services, items, modifications]) expect(await columnCount(cards)).toBe(1);
  await expectFlowingColumns(factGroups, 1);
  await expectNoHorizontalOverflow(guest, "320px guest cards");
  await expectClamped(guest);
  await guest.setViewportSize(original);
}

/** "More" expands a long description in place and "Less" clamps it again; short text has none. */
async function expectClamped(guest: Page) {
  const items = section(guest, "maintenance").getByTestId("guest-action-item");
  const short = items.filter({ hasText: "Synthetic brake squeal" });
  await expect(short.getByTestId("clamped-text")).toHaveText("Synthetic issue description");
  await expect(short.getByRole("button")).toHaveCount(0);
  const long = items.filter({ hasText: "Synthetic oil leak" });
  const text = long.getByTestId("clamped-text");
  const more = long.getByRole("button", { name: "More" });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  const fits = () => text.evaluate((element) => element.scrollHeight <= element.clientHeight);
  expect(await fits()).toBe(false);
  await more.focus();
  await guest.keyboard.press("Enter");
  const less = long.getByRole("button", { name: "Less" });
  await expect(less).toHaveAttribute("aria-expanded", "true");
  await expect(less).toBeFocused();
  expect(await fits()).toBe(true);
  await expect(text).toContainText("Synthetic final words.");
  await guest.keyboard.press("Space");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  expect(await fits()).toBe(false);
}

test("the owner creates a link with the defaults and sees it once", async ({ page }, testInfo) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await openSharing(page);
  await newLink(page).click();
  const dialog = page.getByRole("dialog", { name: "New share link" });
  await expect(dialog).toBeVisible();

  // The keyboard stays in the dialog; Escape closes it and returns to the button.
  for (let press = 0; press < 30; press += 1) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(newLink(page)).toBeFocused();
  await page.keyboard.press("Enter");

  await dialog.getByRole("combobox").selectOption({ label: CAR });
  for (const name of [
    "VIN",
    "Service history with notes",
    "Maintenance and open issues",
    "Modifications",
    "Wheels & tires",
    "Factory specification"
  ])
    await expect(dialog.getByRole("checkbox", { name, exact: true }), name).toBeChecked();
  for (const name of ["Costs", "Invoices and documents", "Photo places"])
    await expect(dialog.getByRole("checkbox", { name, exact: true }), name).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /Synthetic sale photos/ })).not.toBeChecked();
  await expect(dialog.getByRole("radio", { name: "7 days" })).toBeChecked();
  await expect(dialog.getByText("(never the purchase price)")).toBeVisible();
  await expect(dialog.getByText("May show your name, address or personal ID code.")).toBeVisible();
  // M11b follow-up: no example placeholder; the label is enough.
  await expect(dialog.getByLabel("Name")).not.toHaveAttribute("placeholder");
  // The name is required.
  await dialog.getByRole("button", { name: "Create link" }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Name").fill("Buyer – Martin");
  await reviewScreenshot(page, `m11b-dialog-${testInfo.project.name}`, { fullPage: false });

  const url = await createdLink(page);
  links.defaults = url;
  expect(new URL(url).origin).toBe(new URL(page.url()).origin);
  const created = page.getByRole("dialog", { name: "Your share link" });
  await expect(created.getByText(/Save it now: it's shown only once\./)).toBeVisible();
  await created.getByRole("button", { name: "Copy link" }).click();
  await expect(created.getByRole("button", { name: "Copied" })).toBeVisible();
  await expect(created.getByRole("status")).toHaveText("Copied to the clipboard.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  await reviewScreenshot(page, `m11b-created-${testInfo.project.name}`, { fullPage: false });
  await created.getByRole("button", { name: "Done" }).click();
  await expect(newLink(page)).toBeFocused();

  const link = row(page, "Buyer – Martin");
  await expect(link).toContainText(CAR);
  await expect(link).toContainText("VIN, history, maintenance, mods, tires, factory spec");
  await expect(link).toContainText(/Active · expires \d{1,2} \w{3} \d{4}/);
  await expect(link).toContainText("Not opened yet");
  await reloadPage(page);
  await expect(link).toBeVisible();
  expect(await page.content()).not.toContain(url.split("/share/")[1]);

  await openPage(page, "/settings");
  if (isMobile(testInfo))
    await expect(page.getByRole("link", { name: /Sharing/ })).toContainText("1 active link");
});

test("a buyer sees the car without costs, documents or photos", async ({
  page,
  browser
}, testInfo) => {
  test.setTimeout(LONG_FLOW_TIMEOUT);
  const problems: string[] = [];
  const context = await freshContext(browser);
  const guest = await guestPage(context, problems);
  await openPage(guest, links.defaults ?? "");
  // The secret has left the address bar for an HttpOnly cookie.
  await expect(guest).toHaveURL(/\/share$/);
  const cookie = (await context.cookies()).find(({ name }) => name === "mboard_share");
  expect(cookie).toMatchObject({ httpOnly: true, path: "/share", sameSite: "Lax" });
  expect(links.defaults?.endsWith(cookie?.value ?? "x")).toBe(true);

  await expect(guest.getByText(/^Shared read-only · expires \d{1,2} \w{3} \d{4}$/)).toBeVisible();
  const summary = section(guest, "summary");
  await expect(summary.getByRole("heading", { level: 1, name: CAR })).toBeVisible();
  await expect(summary).toContainText(VIN);
  await expect(summary).toContainText("84,225 km");
  await expect(summary).toContainText("Synthetic Summer");
  const image = guest.getByTestId("guest-image");
  await expect
    .poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  expect(await image.evaluate((element) => getComputedStyle(element).transform)).toBe(
    "matrix(-1, 0, 0, 1, 0, 0)"
  );

  const jump = guest.getByRole("navigation", { name: "On this page" });
  await expect(jump.getByRole("link")).toHaveText([
    "Service history",
    "Maintenance",
    "Modifications",
    "Wheels & tires",
    "Factory specification"
  ]);

  // Ten events (M11b follow-up; was twenty), then all of them.
  const history = section(guest, "history");
  const events = history.locator("ol").first().getByTestId("guest-event");
  await expect(events).toHaveCount(24);
  await expect(events.filter({ visible: true })).toHaveCount(10);
  await expect(events.first()).toContainText("Synthetic oil service");
  await expect(events.first()).toContainText("≈84,000 km");
  await expect(events.first()).toContainText("Synthetic note for the buyer");
  await checkWidths(guest, testInfo, "guest-defaults");
  await guest.getByRole("button", { name: "Show all 24" }).press("Enter");
  await expect(events.filter({ visible: true })).toHaveCount(24);
  expect(await guest.evaluate(() => document.activeElement?.getAttribute("data-entry"))).toBe("10");
  const previous = history.getByText("Previous owners · 1 known job");
  await expect(history.getByText("Synthetic earlier inspection")).toBeHidden();
  await previous.click();
  await expect(history.getByText("Synthetic earlier inspection")).toBeVisible();

  await expect(section(guest, "maintenance")).toContainText("Next at 90,000 km");
  await expect(section(guest, "maintenance")).toContainText("Synthetic brake squeal");
  await expect(section(guest, "maintenance")).toContainText("Synthetic issue description");
  await expect(section(guest, "modifications")).toContainText("Synthetic exhaust");
  await expect(section(guest, "tires")).toContainText("On car");
  await expect(section(guest, "factory")).toContainText(VIN);
  await expectGuestCards(guest, testInfo);

  // Nothing the link leaves out is anywhere in the page, its data included.
  await expect(section(guest, "spending")).toHaveCount(0);
  await expect(section(guest, "photos")).toHaveCount(0);
  const html = await (await context.request.get("/share")).text();
  for (const text of [
    "€",
    "Synthetic invoice",
    "Synthetic sale photos",
    "Tartu",
    "31,415",
    "Synthetic premium",
    "Synthetic completed task",
    "Synthetic second car",
    accountEmail("m11b", testInfo)
  ])
    expect(html, text).not.toContain(text);

  // No way into the app, and nothing of it: no navigation, sign-in or other origin.
  await expect(guest.locator("aside")).toHaveCount(0);
  await expect(guest.getByRole("link", { name: /Overview|Sign in|Settings/ })).toHaveCount(0);
  const response = await context.request.get("/share");
  const headers = response.headers();
  expect(headers["referrer-policy"]).toBe("no-referrer");
  expect(headers["x-robots-tag"]).toBe("noindex, nofollow");
  expect(headers["cache-control"]).toContain("no-store");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["content-security-policy"]).toContain("default-src 'none'");
  expect(problems).toEqual([]);
  await context.close();

  await openSharing(page);
  await expect(row(page, "Buyer – Martin")).toContainText(/Opened once · last (just now|\d+ min)/);
});

test("a link with everything shows costs, documents and photos", async ({
  page,
  browser
}, testInfo) => {
  test.setTimeout(LONG_FLOW_TIMEOUT);
  await openSharing(page);
  await newLink(page).click();
  const dialog = page.getByRole("dialog", { name: "New share link" });
  await dialog.getByLabel("Name").fill("Friend – everything");
  await dialog.getByRole("combobox").selectOption({ label: CAR });
  await dialog.getByText("30 days").click();
  for (const name of ["Costs", "Invoices and documents", "Photo places", /Synthetic sale photos/])
    await dialog.getByRole("checkbox", { name }).check();
  links.everything = await createdLink(page);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(row(page, "Friend – everything")).toContainText(
    "VIN, history, maintenance, mods, tires, factory spec · costs · documents · 1 album · photo places"
  );
  await checkWidths(page, testInfo, "sharing-list");

  const problems: string[] = [];
  const context = await freshContext(browser);
  const guest = await guestPage(context, problems);
  await openPage(guest, links.everything);
  const first = section(guest, "history").getByTestId("guest-event").first();
  await expect(first.getByTestId("guest-cost")).toHaveText("≈€450.00");
  const spending = section(guest, "spending");
  await expect(spending).toContainText("Since 8 Jul 2024");
  await expect(spending.getByTestId("guest-total")).toHaveText("≈€1,450.00");
  await expect(spending).toContainText("Purchase, fuel, insurance and taxes aren't included.");
  const html = await (await context.request.get("/share")).text();
  for (const text of ["31,415", "999.99", "€0"]) expect(html, text).not.toContain(text);

  const invoice = first.getByRole("link", { name: "Synthetic invoice.pdf" });
  const file = await context.request.get((await invoice.getAttribute("href")) ?? "");
  expect(file.status()).toBe(200);
  expect(file.headers()["content-disposition"]).toMatch(/^attachment;/);
  expect(file.headers()["cache-control"]).toMatch(/^private, no-store/);
  expect(file.headers()["referrer-policy"]).toBe("no-referrer");

  // The viewer: opened and moved with the keyboard, focus returns to the last photo.
  const photos = section(guest, "photos");
  await expect(photos).toContainText("Synthetic sale photos");
  const tiles = photos.locator("button[data-photo]");
  await expect(tiles).toHaveCount(3);
  await tiles.first().scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      tiles
        .locator("img")
        .evaluateAll((images) =>
          images.every((element) => (element as HTMLImageElement).naturalWidth > 0)
        )
    )
    .toBe(true);
  await checkWidths(guest, testInfo, "guest-everything");
  await tiles.first().focus();
  await guest.keyboard.press("Enter");
  const viewer = guest.getByTestId("guest-viewer");
  await expect(viewer).toBeFocused();
  await expect(viewer.getByTestId("guest-viewer-position")).toHaveText("1 of 3");
  await expect(viewer).toContainText("Taken 3 Jan 2026");
  await expect(viewer.getByTestId("guest-viewer-place")).toContainText("Tartu, Estonia");
  await expect(viewer.getByRole("button", { name: "Previous photo" })).toBeDisabled();
  const shown = viewer.getByTestId("guest-viewer-image");
  await expect
    .poll(() => shown.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await reviewScreenshot(guest, `m11b-viewer-${testInfo.project.name}`, { fullPage: false });
  await expect(viewer.getByRole("link")).toHaveCount(0);
  await guest.keyboard.press("ArrowRight");
  await expect(viewer.getByTestId("guest-viewer-position")).toHaveText("2 of 3");
  await expect(viewer.getByTestId("guest-viewer-place")).toHaveCount(0);
  await viewer.getByRole("button", { name: "Next photo" }).click();
  await expect(viewer.getByTestId("guest-viewer-position")).toHaveText("3 of 3");
  await guest.keyboard.press("ArrowRight");
  await expect(viewer.getByTestId("guest-viewer-position")).toHaveText("3 of 3");
  await expect(viewer.getByRole("button", { name: "Next photo" })).toBeDisabled();
  await expect(viewer.getByRole("button", { name: "Next photo" })).toBeFocused();
  await guest.keyboard.press("ArrowLeft");
  await expect(viewer.getByTestId("guest-viewer-position")).toHaveText("2 of 3");
  await guest.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(tiles.nth(1)).toBeFocused();
  expect(problems).toEqual([]);

  // The same photo is closed to a link without the album, and to nobody's link.
  const photoUrl = await tiles.first().locator("img").getAttribute("src");
  const other = await freshContext(browser);
  expect((await other.request.get(photoUrl ?? "")).status()).toBe(404);
  await (await other.newPage()).goto(links.defaults ?? "");
  expect((await other.request.get(photoUrl ?? "")).status()).toBe(404);
  await other.close();
  await context.close();
});

test("revoking a link closes the guest's open page at once", async ({
  page,
  browser
}, testInfo) => {
  const context = await freshContext(browser);
  const guest = await context.newPage();
  await openPage(guest, links.everything ?? "");
  await expect(guest.getByRole("heading", { level: 1, name: CAR })).toBeVisible();

  await openSharing(page);
  const link = row(page, "Friend – everything");
  await expect(link).toContainText(/Opened \w+/);
  await link.getByRole("button", { name: /^Revoke/ }).click();
  const confirm = page.getByRole("alertdialog", { name: "Revoke Friend – everything?" });
  await expect(confirm).toContainText("The link stops working immediately.");
  await confirm.getByRole("button", { name: "Revoke link" }).click();
  await expect(link).toContainText("Revoked");

  const reloaded = await guest.reload();
  expect(reloaded?.status()).toBe(404);
  await expectNeutral(guest);
  expect((await guest.goto(links.everything ?? ""))?.status()).toBe(404);
  await expectNeutral(guest);
  await reviewScreenshot(guest, `m11b-neutral-revoked-${testInfo.project.name}`);
  await context.close();

  await link.getByRole("button", { name: /^Remove/ }).click();
  await page.getByRole("button", { name: "Remove from list" }).click();
  await expect(link).toHaveCount(0);
  await expect(row(page, "Buyer – Martin")).toContainText("Active");
});

test("wheels & tires use one column per set, up to three", async ({ page, browser }, testInfo) => {
  test.setTimeout(LONG_FLOW_TIMEOUT);
  // M11b follow-up: never more columns than sets; two from 640 px, three from 1024 px.
  const context = await freshContext(browser);
  const guest = await context.newPage();
  await openPage(guest, links.defaults ?? "");
  const cards = section(guest, "tires").getByTestId("guest-tire-set");
  const grid = section(guest, "tires").getByTestId("guest-tire-grid");
  const original = guest.viewportSize();
  if (!original) throw new Error("The project has no viewport size.");
  const columnsAt = async (width: number) => {
    await guest.setViewportSize({ width, height: original.height });
    await expectNoHorizontalOverflow(guest, `${width}px tires`);
    return columnCount(cards);
  };

  // One set fills the row.
  await expect(cards).toHaveCount(1);
  const [cardWidth, gridWidth] = await Promise.all([
    cards.first().evaluate((element) => element.getBoundingClientRect().width),
    grid.evaluate((element) => element.getBoundingClientRect().width)
  ]);
  expect(Math.abs(cardWidth - gridWidth)).toBeLessThanOrEqual(1);

  const vehicles = (await (await page.request.get("/api/v1/vehicles")).json()) as {
    data: Array<{ id: string; model: string }>;
  };
  const car = vehicles.data.find(({ model }) => model === CAR);
  const size = { widthMm: 225, aspectRatio: 40, rimDiameterIn: 18, marking: null };
  const addSet = async (model: string) => {
    const response = await page.request.post(`/api/v1/vehicles/${car?.id}/tire-sets`, {
      headers: { origin: new URL(guest.url()).origin },
      data: {
        brand: "Synthetic",
        model,
        type: "winter_friction",
        front: size,
        rear: size,
        wheelSetId: null,
        distanceBefore: { kind: "new", km: null },
        notes: null,
        idempotencyKey: randomUUID()
      }
    });
    expect(response.ok(), model).toBe(true);
    await reloadPage(guest);
  };

  const expected = isMobile(testInfo)
    ? // Phones: one column at every width below 640 px.
      [
        { width: 390, columns: [1, 1, 1] },
        { width: 320, columns: [1, 1, 1] }
      ]
    : [
        { width: 1280, columns: [1, 2, 3] },
        { width: 1024, columns: [1, 2, 3] },
        { width: 768, columns: [1, 2, 2] }
      ];
  for (const [step, model] of [null, "Winter A", "Winter B"].entries()) {
    if (model) await addSet(model);
    await expect(cards).toHaveCount(step + 1);
    for (const { width, columns } of expected)
      expect(await columnsAt(width), `${step + 1} sets at ${width}px`).toBe(columns[step]);
  }
  // The set on the car stays first.
  await expect(cards.first()).toContainText("On car");
  await reviewScreenshot(guest, `m11b-guest-tires-${testInfo.project.name}`);
  await guest.setViewportSize(original);
  await context.close();
});
