import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "./fixtures";
import { localCalendarDate } from "@mboard/domain";

import { accountEmail, expectSingleAddAction, openPage, reviewScreenshot, signIn } from "./helpers";

// Milestone 8: the Expenses page (ADR-020). One synthetic account per project (`e2e-m8-<project>`,
// desktop and mobile) owns a car acquired on 1 Jan two years ago for €20,000.00 with expenses in
// the current and the previous Europe/Tallinn year (see `seedExpenseFixtures`); a second account
// (`e2e-m8-empty-<project>`) has a car without expenses. The tests only read (adding an expense
// from this page is tested in polish.spec.ts with its own account).

const storageState = join(
  tmpdir(),
  `mboard-e2e-m8-${process.env.TEST_WORKER_INDEX ?? "main"}.json`
);

/** The seeding day's Tallinn year; the seed places expenses relative to it. */
const thisYear = Number(
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Tallinn", year: "numeric" }).format(
    new Date()
  )
);
const lastYear = thisYear - 1;

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name === "tablet", "M8 expense flows run on desktop and mobile.");
});

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(dimensions.scrollWidth, `${label} overflowed`).toBeLessThanOrEqual(dimensions.clientWidth);
}

/** The project width plus 1024 px (desktop) or 320 px (phone), without horizontal overflow. */
async function checkWidths(page: Page, testInfo: TestInfo, label: string) {
  await expectNoHorizontalOverflow(page, `${testInfo.project.name} ${label}`);
  await reviewScreenshot(page, `m8-${label}-${testInfo.project.name}`);
  const original = page.viewportSize();
  const extra = testInfo.project.name === "desktop" ? 1024 : 320;
  if (original) {
    await page.setViewportSize({ width: extra, height: original.height });
    await expectNoHorizontalOverflow(page, `${extra}px ${label}`);
    await reviewScreenshot(page, `m8-${label}-${extra}`);
    await page.setViewportSize(original);
  }
}

/** The acquisition date the seed uses: 1 January two years before the seeding year. */
const acquired = `1 Jan ${thisYear - 2}`;

async function box(locator: Locator) {
  const value = await locator.boundingBox();
  if (!value) throw new Error("The element has no layout box.");
  return value;
}

/** Rows below 640 px (label left, amount right); columns side by side from 640 px. */
async function expectOwnershipLayout(page: Page, layout: "rows" | "columns") {
  const card = page.getByTestId("cost-of-ownership");
  const purchase = card.getByTestId("ownership-purchase");
  const expenses = card.getByTestId("ownership-expenses");
  const heading = await box(card.getByRole("heading", { name: "Cost of ownership" }));
  const since = await box(card.getByTestId("ownership-since"));
  const purchaseBox = await box(purchase);
  const expensesBox = await box(expenses);
  const label = await box(purchase.getByText("Purchase price", { exact: true }));
  const amount = await box(purchase.getByText("€20,000.00", { exact: true }));
  const bar = await box(card.getByTestId("ownership-bar"));
  const divider = card.getByTestId("ownership-divider");
  // No "+" between the amounts at any width.
  await expect(card.getByText("+", { exact: true })).toHaveCount(0);
  if (layout === "columns") {
    // Side by side, left-aligned and only as wide as their content, with a thin divider between.
    expect(Math.abs(purchaseBox.y - expensesBox.y)).toBeLessThan(2);
    expect(Math.abs(purchaseBox.x - bar.x)).toBeLessThan(2);
    expect(purchaseBox.width).toBeGreaterThanOrEqual(159);
    expect(expensesBox.x + expensesBox.width).toBeLessThan(bar.x + bar.width * 0.75);
    await expect(divider).toBeVisible();
    const line = await box(divider);
    expect(Math.round(line.width)).toBe(1);
    expect(line.x).toBeGreaterThanOrEqual(purchaseBox.x + purchaseBox.width + 16);
    expect(expensesBox.x).toBeGreaterThanOrEqual(line.x + line.width + 16);
    expect(amount.y).toBeGreaterThan(label.y);
    expect(since.x).toBeGreaterThan(heading.x + heading.width);
  } else {
    await expect(divider).toBeHidden();
    expect(expensesBox.y).toBeGreaterThanOrEqual(purchaseBox.y + purchaseBox.height);
    expect(amount.x).toBeGreaterThan(label.x + label.width);
    expect(Math.abs(amount.x + amount.width - (purchaseBox.x + purchaseBox.width))).toBeLessThan(2);
    expect(since.y).toBeGreaterThanOrEqual(heading.y + heading.height);
  }
}

async function expectCostOfOwnership(page: Page, testInfo: TestInfo) {
  const card = page.getByTestId("cost-of-ownership");
  await expect(card.getByTestId("ownership-since")).toHaveText(`Since ${acquired}`);
  await expect(card.getByTestId("ownership-total")).toHaveText("≈€21,500.00");
  await expect(card).toContainText("Purchase price and everything recorded since");
  await expect(card.getByTestId("ownership-unknown")).toHaveText("1 amount unknown, not included");
  // 2,000,000 : 150,000 cents → 93 % and 7 % (largest remainder, sums to 100).
  await expect(card.getByTestId("ownership-purchase")).toHaveText(
    `Purchase price€20,000.0093% · ${acquired}`
  );
  await expect(card.getByTestId("ownership-expenses")).toHaveText(
    "Recorded expenses≈€1,500.007% · 6 expenses"
  );
  const bar = card.getByTestId("ownership-bar");
  await expect(bar).toHaveAttribute("aria-hidden", "true");
  const segments = bar.locator("span");
  await expect(segments).toHaveCount(2);
  const [grey, blue] = [await box(segments.nth(0)), await box(segments.nth(1))];
  // Proportional split with a 2 px gap.
  expect(grey.width / (grey.width + blue.width)).toBeCloseTo(0.93, 1);
  expect(Math.round(blue.x - (grey.x + grey.width))).toBe(2);
  await expectOwnershipLayout(page, testInfo.project.name === "mobile" ? "rows" : "columns");
}

async function gotoExpenses(page: Page, url = "/statistics-expenses") {
  await openPage(page, url);
  await expect(page.getByRole("heading", { level: 1, name: "Expenses" })).toBeVisible();
}

function categoryRow(page: Page, label: string): Locator {
  return page.getByTestId("expense-category").filter({ hasText: label });
}

function biggestRow(page: Page, text: string): Locator {
  return page.getByTestId("biggest-expense").filter({ hasText: text });
}

test.describe("without expenses", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("shows one empty line and no numbers", async ({ page }, testInfo) => {
    await signIn(page, accountEmail("m8-empty", testInfo));
    await gotoExpenses(page);
    await expect(page.getByTestId("expenses-empty")).toHaveText("No expenses yet.");
    // M12c: an expense can be added from the page itself.
    // M12c follow-up: the same place and look (Plus icon) as Fuel's "Add refuel".
    await expectSingleAddAction(page, testInfo, "page-actions", "Add expense");
    await expect(page.getByTestId("expenses-summary")).toHaveCount(0);
    await expect(page.getByTestId("expenses-year-filter")).toHaveCount(0);
    await checkWidths(page, testInfo, "empty");
  });
});

test.describe("with expenses", () => {
  test.use({ storageState });

  test.beforeAll(async ({ browser }, testInfo) => {
    if (testInfo.project.name === "tablet") return;
    const baseURL = testInfo.project.use.baseURL;
    if (!baseURL) throw new Error("The Playwright baseURL is not configured.");
    const context = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] }
    });
    const page = await context.newPage();
    await signIn(page, accountEmail("m8", testInfo));
    await context.storageState({ path: storageState });
    await context.close();
  });

  test("navigation label, All time summary, categories, biggest, per year and ownership", async ({
    page
  }, testInfo) => {
    await openPage(page, "/");
    if (testInfo.project.name === "mobile") {
      await page.getByRole("button", { name: "Open more navigation" }).click();
      await page.getByRole("dialog").getByRole("link", { name: "Expenses", exact: true }).click();
    } else {
      await page
        .getByRole("navigation", { name: "Primary" })
        .getByRole("link", { name: "Expenses", exact: true })
        .click();
    }
    await expect(page).toHaveURL(/\/statistics-expenses$/);
    await expect(page.getByRole("heading", { level: 1, name: "Expenses" })).toBeVisible();

    const chips = page.getByTestId("expenses-year-filter").getByRole("link");
    await expect(chips).toHaveText(["All time", String(thisYear), String(lastYear)]);
    await expect(chips.first()).toHaveAttribute("aria-current", "page");

    // An approximate amount (the oil service) makes every sum that includes it "≈".
    const total = page.getByTestId("expenses-total");
    await expect(total).toContainText("≈€1,500.00");
    await expect(total).toContainText("1 amount unknown, not included");
    await expect(total).not.toContainText("than by");
    await expect(page.getByTestId("expenses-average")).toContainText(/≈€[\d,]+\.\d{2}/);
    await expect(page.getByTestId("expenses-count")).toContainText("7");
    // M12c: the car has no odometer at purchase, so Cost per km is unknown with the reason.
    const perKm = page.getByTestId("expenses-cost-per-km");
    await expect(perKm).toContainText("Unknown");
    await expect(perKm).toContainText("Add the odometer at purchase in My Garage");
    await expect(perKm).not.toContainText("€0");

    const categories = page.getByTestId("expense-category");
    await expect(categories).toHaveCount(6);
    await expect(categories.nth(0)).toContainText(/Repairs\s*€600\.00 · 40%/);
    await expect(categories.nth(1)).toContainText(/Insurance\s*€400\.00 · 27%/);
    await expect(categories.nth(2)).toContainText(/Maintenance\s*≈€370\.00 · 25%/);
    await expect(categories.nth(3)).toContainText(/Fuel\s*€80\.00 · 5%/);
    await expect(categories.nth(4)).toContainText(/Detailing\s*€50\.00 · 3%/);
    await expect(categories.nth(5)).toContainText(/Taxes & fees\s*Unknown/);
    await expect(categoryRow(page, "Repairs").getByRole("link")).toHaveAttribute(
      "href",
      "/history?category=repairs"
    );

    const biggest = page.getByTestId("biggest-expense");
    await expect(biggest).toHaveCount(5);
    await expect(biggest.nth(0)).toContainText("Synthetic M8 brake repair");
    await expect(biggest.nth(0)).toContainText("€600.00");
    await expect(biggest.nth(1)).toContainText("Synthetic M8 insurance");
    await expect(biggest.nth(2)).toContainText("≈€250.00");
    await expect(biggest.nth(3)).toContainText("Synthetic M8 inspection");
    await expect(biggest.nth(4)).toContainText("Neste Synthetic M8 Road");
    await expect(page.getByText("Synthetic M8 wash")).toHaveCount(0);

    const chart = page.getByTestId("yearly-chart");
    await expect(chart).toBeVisible();
    await chart.getByText("Show as table").click();
    const rows = chart.getByRole("row");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(1)).toContainText(`${thisYear}`);
    await expect(rows.nth(1)).toContainText("≈€500.00");
    await expect(rows.nth(2)).toContainText(`${lastYear}`);
    await expect(rows.nth(2)).toContainText("€1,000.00");

    await expectCostOfOwnership(page, testInfo);
    await checkWidths(page, testInfo, "all-time");
    // The breakdown is two columns from 640 px (also at 1024) and two rows below (also at 320).
    const original = page.viewportSize();
    if (original) {
      const mobile = testInfo.project.name === "mobile";
      await page.setViewportSize({ width: mobile ? 320 : 1024, height: original.height });
      await expectOwnershipLayout(page, mobile ? "rows" : "columns");
      await page.setViewportSize(original);
    }
  });

  test("year chips scope the figures; the comparison, chart and ownership follow the rules", async ({
    page
  }, testInfo) => {
    await gotoExpenses(page);
    await page
      .getByTestId("expenses-year-filter")
      .getByRole("link", { name: String(thisYear) })
      .click();
    await expect(page).toHaveURL(new RegExp(`year=${thisYear}$`));
    await expect(
      page.getByTestId("expenses-year-filter").getByRole("link", { name: String(thisYear) })
    ).toHaveAttribute("aria-current", "page");
    const total = page.getByTestId("expenses-total");
    await expect(total).toContainText("≈€500.00");
    // Owned since two years ago, so the same range last year is compared.
    await expect(total).toContainText(/(less|more) than by \d{1,2} \w{3} \d{4}|same as by/);
    // M12h: last year's parking fee (15 June) has no amount, and the line says so.
    if (localCalendarDate(new Date()).slice(5) >= "06-15")
      await expect(total).toContainText(/ \(1 amount unknown, not included\)/);
    await expect(page.getByTestId("expenses-count")).toContainText("4");
    await expect(page.getByTestId("yearly-chart")).toHaveCount(0);
    await expect(page.getByTestId("cost-of-ownership")).toHaveCount(0);
    // M12c: Cost per km is All time only.
    await expect(page.getByTestId("expenses-cost-per-km")).toHaveCount(0);
    await reviewScreenshot(page, `m8-this-year-${testInfo.project.name}`);

    await gotoExpenses(page, `/statistics-expenses?year=${lastYear}`);
    await expect(total).toContainText("€1,000.00");
    await expect(total).not.toContainText("≈");
    await expect(total).not.toContainText("than by");
    await expect(total).toContainText("1 amount unknown, not included");
    await expect(page.getByTestId("expense-category")).toHaveCount(3);
    await expect(page.getByTestId("yearly-chart")).toHaveCount(0);
  });

  test("category links open History by category and year, and Fuel for refuels", async ({
    page
  }) => {
    await gotoExpenses(page, `/statistics-expenses?year=${lastYear}`);
    await categoryRow(page, "Repairs").getByRole("link").click();
    await expect(page).toHaveURL(
      new RegExp(`/history[?]category=repairs&from=${lastYear}-01-01&to=${lastYear}-12-31$`)
    );
    await expect(page.getByRole("heading", { level: 1, name: "History" })).toBeVisible();
    await expect(page.getByText("Synthetic M8 brake repair").first()).toBeVisible();
    await expect(page.getByText("Synthetic M8 insurance")).toHaveCount(0);

    await gotoExpenses(page);
    await categoryRow(page, "Fuel").getByRole("link").click();
    await expect(page).toHaveURL(/\/fuel-consumption$/);
    await expect(page.getByRole("heading", { level: 1, name: "Fuel" })).toBeVisible();
  });

  test("biggest expenses open their records", async ({ page }) => {
    await gotoExpenses(page);
    await biggestRow(page, "Synthetic M8 brake repair").getByRole("link").click();
    await expect(page).toHaveURL(/\/history\?entry=expense%3A/);
    await expect(page.getByTestId("history-detail")).toContainText("€600.00");

    await gotoExpenses(page);
    await biggestRow(page, "Synthetic M8 inspection").getByRole("link").click();
    await expect(page).toHaveURL(/\/history\?entry=event%3A/);
    await expect(page.getByTestId("history-detail")).toContainText("Synthetic M8 inspection");

    await gotoExpenses(page);
    await biggestRow(page, "Neste Synthetic M8 Road").getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`/fuel-consumption\\?year=${thisYear}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Fuel" })).toBeVisible();
  });
});
