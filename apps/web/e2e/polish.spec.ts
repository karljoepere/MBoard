import { expect, test, type Page, type TestInfo } from "./fixtures";

import { accountEmail, openPage, reviewScreenshot, signIn } from "./helpers";

// Milestone 12c: the owner's site sweep. One synthetic owner per project (`e2e-m12c-<project>`,
// desktop and mobile) with a car acquired on 8 Jul 2024 at 49,000 km, twelve odometer readings up
// to 84,555 km, €10,080.00 of recorded costs and eight empty albums (`seedPolishFixtures`), and an
// administrator without a vehicle (`e2e-m12c-admin-<project>`). Tablet widths are checked by
// resizing the desktop page.

test.describe.configure({ mode: "serial" });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name === "tablet", "M12c flows run on desktop and mobile.");
});

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(dimensions.scrollWidth, `${label} overflowed`).toBeLessThanOrEqual(dimensions.clientWidth);
}

/**
 * Review screenshots at 1440, 768 and 390 px (desktop project) or the phone's 390 px (mobile
 * project), each width without horizontal overflow.
 */
async function reviewWidths(page: Page, testInfo: TestInfo, name: string) {
  const original = page.viewportSize();
  const widths = testInfo.project.name === "desktop" ? [1440, 768, 390] : [390];
  for (const width of widths) {
    if (testInfo.project.name === "desktop")
      await page.setViewportSize({ width, height: original?.height ?? 900 });
    await expectNoHorizontalOverflow(page, `${width}px ${name}`);
    await reviewScreenshot(
      page,
      `m12c-${name}-${width}${testInfo.project.name === "mobile" ? "-mobile" : ""}`
    );
  }
  if (original) await page.setViewportSize(original);
}

test("Expenses: Cost per km in All time only, and Add expense refreshes every figure", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m12c", testInfo));
  await openPage(page, "/statistics-expenses");
  const total = page.getByTestId("expenses-total");
  const perKm = page.getByTestId("expenses-cost-per-km");
  // €10,080.00 (refuel included) ÷ 35,555 km = 28.35 cents.
  await expect(total).toContainText("€10,080.00");
  await expect(perKm).toContainText("Cost per km");
  await expect(perKm).toContainText("€0.28");
  await expect(perKm).toContainText("Recorded costs ÷ 35,555 km since 8 Jul 2024");
  await expect(page.getByTestId("expenses-count")).toContainText("3");
  // The four cards: 2 × 2 on phones, one row from 1024 px.
  const boxes = await page
    .getByTestId("expenses-summary")
    .locator(":scope > section")
    .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().y));
  expect(boxes).toHaveLength(4);
  expect(new Set(boxes.map(Math.round)).size).toBe(testInfo.project.name === "mobile" ? 2 : 1);
  await reviewWidths(page, testInfo, "expenses-all-time");

  // A year view has no Cost per km.
  const year = String(new Date().getFullYear());
  await page.getByTestId("expenses-year-filter").getByRole("link", { name: year }).click();
  await expect(page).toHaveURL(new RegExp(`year=${year}$`));
  await expect(total).toBeVisible();
  await expect(perKm).toHaveCount(0);
  await page.getByTestId("expenses-year-filter").getByRole("link", { name: "All time" }).click();
  await expect(perKm).toBeVisible();

  // M12c §4c: the existing expense dialog from the page action row; Fuel is not offered.
  const actions = page.getByTestId("page-actions");
  await actions.getByRole("button", { name: "Add expense", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add expense" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("One cost. Leave the amount empty if you don't know it.");
  const category = dialog.getByLabel("Category");
  await expect(category.locator("option", { hasText: /^Fuel$/ })).toHaveCount(0);
  await category.selectOption("detailing");
  await dialog.getByLabel("Amount (EUR)").fill("555.50");
  await dialog.getByLabel("Vendor or description").fill("Synthetic M12c detailing");
  await dialog.getByRole("button", { name: "Add expense" }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  // The page is derived again: total, Cost per km, count and categories.
  await expect(total).toContainText("€10,635.50");
  await expect(perKm).toContainText("€0.30");
  await expect(page.getByTestId("expenses-count")).toContainText("4");
  await expect(page.getByTestId("expense-category").filter({ hasText: "Detailing" })).toContainText(
    "€555.50"
  );
});

test("Maintenance: one short odometer line, one line at 390 px", async ({ page }, testInfo) => {
  await signIn(page, accountEmail("m12c", testInfo));
  await openPage(page, "/maintenance");
  const line = page.getByTestId("maintenance-odometer");
  await expect(line).toHaveText(/^Based on 84,555 km · Manual, \d+ (min|h) ago$/);
  await expect(line.getByTestId("measurement-time")).toHaveAttribute(
    "title",
    /^\d{1,2} \w{3} \d{4}, \d{2}:\d{2} \(Tallinn time\)$/
  );
  const original = page.viewportSize();
  await page.setViewportSize({ width: 390, height: original?.height ?? 844 });
  const height = (await line.boundingBox())?.height ?? 0;
  const lineHeight = await line.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).lineHeight)
  );
  expect(height).toBeLessThan(lineHeight * 1.5);
  if (original) await page.setViewportSize(original);
  await reviewWidths(page, testInfo, "maintenance");
});

test("My Garage: ten newest readings, then Show all; the date field fits at 390 px", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m12c", testInfo));
  await openPage(page, "/settings/garage");
  const history = page.getByTestId("odometer-history");
  const rows = history.getByRole("listitem");
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toContainText("84,555 km");
  await expect(rows.nth(9)).toContainText("66,555 km");
  const showAll = page.getByRole("button", { name: "Show all (12)" });
  await expect(showAll).toBeVisible();
  await reviewWidths(page, testInfo, "garage");
  await showAll.click();
  await expect(rows).toHaveCount(12);
  await expect(rows.last()).toContainText("62,555 km");
  await expect(showAll).toHaveCount(0);
  await expect(rows.nth(10)).toBeFocused();

  // The "Measured at" field stays inside a 390 px screen (iOS gave it a minimum width).
  const original = page.viewportSize();
  await page.setViewportSize({ width: 390, height: original?.height ?? 844 });
  const field = page.getByLabel("Measured at");
  const fieldBox = await field.boundingBox();
  const formBox = await field.locator("xpath=ancestor::form[1]").boundingBox();
  expect((fieldBox?.x ?? 0) + (fieldBox?.width ?? 0)).toBeLessThanOrEqual(
    (formBox?.x ?? 0) + (formBox?.width ?? 0) + 1
  );
  await expectNoHorizontalOverflow(page, "390px garage form");

  // The same field in the Quick actions odometer dialog.
  await openPage(page, "/");
  if (testInfo.project.name === "mobile")
    await page.getByRole("button", { name: "Open quick actions" }).click();
  else {
    await page.setViewportSize(original ?? { width: 1440, height: 900 });
    await page.getByRole("button", { name: "Quick actions" }).click();
  }
  await page
    .getByRole("dialog", { name: "Quick actions" })
    .getByRole("button", { name: /Record odometer/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Record odometer" });
  await expect(dialog).toBeVisible();
  const measured = await dialog.getByLabel("Measured at").boundingBox();
  const dialogBox = await dialog.boundingBox();
  expect((measured?.x ?? 0) + (measured?.width ?? 0)).toBeLessThanOrEqual(
    (dialogBox?.x ?? 0) + (dialogBox?.width ?? 0)
  );
  await reviewScreenshot(page, `m12c-quick-odometer-${testInfo.project.name}`);
  if (original) await page.setViewportSize(original);
});

test("Gallery: six albums, then Show all albums", async ({ page }, testInfo) => {
  await signIn(page, accountEmail("m12c", testInfo));
  await openPage(page, "/gallery");
  await expect(page.getByRole("heading", { name: "Albums (8)" })).toBeVisible();
  const tiles = page.getByTestId("album-tile");
  const visible = tiles.filter({ visible: true });
  await expect(visible).toHaveCount(6);
  const firstSix = await visible.allTextContents();
  const showAll = page.getByRole("button", { name: "Show all albums (8)" });
  await reviewWidths(page, testInfo, "gallery");
  await showAll.click();
  await expect(visible).toHaveCount(8);
  await expect(showAll).toHaveCount(0);
  // The same order: the first six stay first, and focus moves to the seventh.
  expect((await visible.allTextContents()).slice(0, 6)).toEqual(firstSix);
  await expect(tiles.nth(6)).toBeFocused();
});

test("Help: every guide opens, for a member and for an administrator", async ({
  page,
  browser
}, testInfo) => {
  const check = async (target: Page, label: string) => {
    await openPage(target, "/settings");
    if (testInfo.project.name === "mobile") {
      const row = target
        .getByRole("navigation", { name: "Settings" })
        .getByRole("link", { name: /^Help\s*How MBoard works$/ });
      await expect(row).toBeVisible();
      await row.click();
    } else {
      await target
        .getByRole("navigation", { name: "Settings sections" })
        .getByRole("link", { name: "Help" })
        .click();
    }
    await expect(target).toHaveURL(/\/settings\/help$/);
    await expect(target.getByRole("heading", { level: 1, name: "Help" })).toBeVisible();
    const guides = target.getByTestId("help-guides").locator(":scope > details");
    await expect(guides).toHaveCount(10);
    for (const guide of await guides.all()) {
      await expect(guide).not.toHaveAttribute("open", "");
      await guide.locator("summary").click();
      await expect(guide).toHaveAttribute("open", "");
      await expect(guide.locator("p, li").first()).toBeVisible();
    }
    await expect(target.getByTestId("help-sign-in-and-two-factor")).toContainText(
      "the administrator can reset two-factor"
    );
    // Keyboard: Enter closes a guide from its summary.
    const first = guides.first().locator("summary");
    await first.focus();
    await target.keyboard.press("Enter");
    await expect(guides.first()).not.toHaveAttribute("open", "");
    await reviewWidths(target, testInfo, `help-${label}`);
  };

  await signIn(page, accountEmail("m12c", testInfo));
  await check(page, "member");

  const baseURL = testInfo.project.use.baseURL;
  if (!baseURL) throw new Error("The Playwright baseURL is not configured.");
  const { viewport, userAgent, isMobile, hasTouch, deviceScaleFactor } = testInfo.project.use;
  const context = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    ...(viewport ? { viewport } : {}),
    ...(userAgent ? { userAgent } : {}),
    ...(isMobile !== undefined ? { isMobile } : {}),
    ...(hasTouch !== undefined ? { hasTouch } : {}),
    ...(deviceScaleFactor !== undefined ? { deviceScaleFactor } : {})
  });
  const admin = await context.newPage();
  await signIn(admin, accountEmail("m12c-admin", testInfo));
  await check(admin, "admin");
  await context.close();
});

test("review screenshots of the other changed pages", async ({ page }, testInfo) => {
  test.skip(process.env.MBOARD_REVIEW_SCREENSHOTS !== "1", "Review screenshots only.");
  // Its own owner with the same records: the spec's other tests already sign "m12c" in five times
  // within the 5-per-minute sign-in limit.
  await signIn(page, accountEmail("m12c-shots", testInfo));
  for (const [path, name] of [
    ["/", "overview-manual"],
    ["/fuel-consumption", "fuel"],
    ["/factory-specification", "factory"],
    ["/settings/bmw", "bmw"],
    ["/history", "history"]
  ] as const) {
    await openPage(page, path);
    await reviewWidths(page, testInfo, name);
  }
});
