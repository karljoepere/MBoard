import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "./fixtures";

import {
  accountEmail,
  expectSingleAddAction,
  openPage,
  reviewScreenshot,
  signIn,
  layoutOf
} from "./helpers";

// Milestone 7: the Fuel page, the Add refuel quick action and the History exclusion. One synthetic
// account per project (`e2e-m7-<project>`, desktop and mobile) owns a petrol car (selected, no
// refuels yet), a diesel car and an electric car, plus one standalone fuel expense. The steps run
// in order; every station, amount and time below is synthetic.
test.describe.configure({ mode: "serial" });

const storageState = join(
  tmpdir(),
  `mboard-e2e-m7-${process.env.TEST_WORKER_INDEX ?? "main"}.json`
);
test.use({ storageState });

test.beforeAll(async ({ browser }, testInfo) => {
  if (layoutOf(testInfo) === "tablet") return;
  const baseURL = testInfo.project.use.baseURL;
  if (!baseURL) throw new Error("The Playwright baseURL is not configured.");
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await signIn(page, accountEmail("m7", testInfo));
  await context.storageState({ path: storageState });
  await context.close();
});

test.beforeEach(({}, testInfo) => {
  test.skip(layoutOf(testInfo) === "tablet", "M7 fuel flows run on desktop and mobile.");
});

/** A cold `next dev` server compiles each new route on its first request. */
const MUTATION_TIMEOUT = 30_000;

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
  await reviewScreenshot(page, `m7-${label}-${testInfo.project.name}`);
  const original = page.viewportSize();
  const extra = layoutOf(testInfo) === "desktop" ? 1024 : 320;
  if (original) {
    await page.setViewportSize({ width: extra, height: original.height });
    await expectNoHorizontalOverflow(page, `${extra}px ${label}`);
    await reviewScreenshot(page, `m7-${label}-${extra}`);
    await page.setViewportSize(original);
  }
}

function dialog(page: Page, name: string): Locator {
  return page.getByRole("dialog", { name });
}

async function gotoFuel(page: Page, url = "/fuel-consumption") {
  await openPage(page, url);
  await expect(page.getByRole("heading", { level: 1, name: "Fuel" })).toBeVisible();
}

/** Radio chips are visually hidden inputs inside their labels; choose by clicking the label. */
async function chooseChip(scope: Locator, name: string) {
  await scope
    .locator("label")
    // An inner `has` locator is resolved relative to each label, so it starts from the page.
    .filter({ has: scope.page().getByRole("radio", { name, exact: true }) })
    .click();
  await expect(scope.getByRole("radio", { name, exact: true })).toBeChecked();
}

async function fillAmounts(form: Locator, litres: string, total: string, price: string) {
  await form.getByLabel("Litres").fill(litres);
  await form.getByLabel("Total paid (EUR)").fill(total);
  await expect(form.getByTestId("live-price")).toContainText(price);
}

/**
 * Saves the dialog and waits until the page's `router.refresh()` has streamed completely, so the
 * next navigation never aborts a refresh mid-stream (which the dev server logs as "The destination
 * stream errored while writing data").
 */
async function saveRefuel(page: Page, form: Locator, name = "Save refuel") {
  const refreshed = page.waitForResponse(
    (response) => {
      const headers = response.request().headers();
      return headers.rsc === "1" && headers["next-router-prefetch"] === undefined;
    },
    { timeout: MUTATION_TIMEOUT }
  );
  await form.getByRole("button", { name }).click();
  await expect(form).toBeHidden({ timeout: MUTATION_TIMEOUT });
  await (await refreshed).finished();
}

async function openQuickActions(page: Page, testInfo: TestInfo): Promise<Locator> {
  await openPage(page, "/");
  const trigger =
    layoutOf(testInfo) === "mobile"
      ? page.getByRole("button", { name: "Open quick actions" })
      : page.getByRole("button", { name: "Quick actions", exact: true });
  await trigger.click();
  return dialog(page, "Quick actions");
}

/** Selects one of the account's cars by model (the selection is per owner, server-side). */
async function selectVehicle(page: Page, model: string) {
  await openPage(page, "/fuel-consumption");
  const selected = await page.evaluate(async (wanted) => {
    const list = (await (await fetch("/api/v1/vehicles")).json()) as {
      data: Array<{ id: string; model: string }>;
    };
    const vehicle = list.data.find((entry) => entry.model === wanted);
    if (!vehicle) return false;
    const response = await fetch(`/api/v1/vehicles/${vehicle.id}/select`, { method: "POST" });
    return response.ok;
  }, model);
  expect(selected, `select ${model}`).toBe(true);
}

function rows(page: Page): Locator {
  return page.getByTestId("refuel-row");
}

test("the empty Fuel page offers Add refuel without charts or statistics", async ({
  page
}, testInfo) => {
  await gotoFuel(page);
  const empty = page.getByTestId("fuel-empty");
  await expect(empty).toContainText("No refuels yet.");
  // The page action "Add refuel" is the only add action (no inline button in the empty state).
  await expect(empty.getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add refuel" })).toHaveCount(1);
  // M12c follow-up: in the page-action row below the title, as on Expenses.
  await expectSingleAddAction(page, testInfo, "fuel-actions", "Add refuel");
  await expect(page.getByTestId("fuel-summary")).toHaveCount(0);
  await expect(page.getByTestId("fuel-charts")).toHaveCount(0);
  await expect(page.getByTestId("fuel-year-filter")).toHaveCount(0);
  // M7: the navigation label is "Fuel" (the sidebar exists from 768 px; phones use "More").
  if (layoutOf(testInfo) === "desktop")
    await expect(page.getByRole("link", { name: "Fuel", exact: true })).toHaveAttribute(
      "href",
      "/fuel-consumption"
    );
  await checkWidths(page, testInfo, "fuel-empty");
});

test("the Add refuel quick action records the first refuel at a new station", async ({
  page
}, testInfo) => {
  const menu = await openQuickActions(page, testInfo);
  const action = menu.getByRole("button", { name: /Add refuel/ });
  await expect(action).toBeEnabled();
  await expect(menu.getByRole("button", { name: /Add photo/ })).toBeEnabled();
  await action.click();
  const form = dialog(page, "Add refuel");
  await expect(form.getByLabel("Litres")).toBeVisible({ timeout: MUTATION_TIMEOUT });
  // Without stations the only station choice is a new one; petrol offers 98 (preferred) and 95.
  await expect(form.getByRole("radio", { name: "New station" })).toBeChecked();
  await expect(form.getByRole("radio", { name: "98", exact: true })).toBeChecked();
  await expect(form.getByRole("radio", { name: "95", exact: true })).not.toBeChecked();
  await expect(form.getByRole("radio", { name: "Diesel" })).toHaveCount(0);
  // No pump price, odometer, full tank, note or attachment fields.
  for (const absent of [/pump/i, /odometer/i, /full tank/i, /note/i])
    await expect(form.getByLabel(absent)).toHaveCount(0);
  await form.getByLabel("Chain").selectOption("circle_k");
  await form.getByLabel("Location").fill("  Synthetic   Kvissentali ");
  await fillAmounts(form, "45,32", "81.08", "€1.789/L");
  await form.getByLabel("Date and time").fill("2026-03-10T09:15");
  await reviewScreenshot(page, `m7-add-refuel-${testInfo.project.name}`, { fullPage: false });
  await saveRefuel(page, form);

  await gotoFuel(page);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Circle K Synthetic Kvissentali");
  await expect(rows(page).first()).toContainText("10 Mar 2026, 09:15");
  await expect(rows(page).first()).toContainText("€81.08");
  await expect(rows(page).first()).toContainText("€1.789/L");
  // One refuel in one month: no chart would be meaningful.
  await expect(page.getByTestId("fuel-charts")).toHaveCount(0);
});

test("chips, statistics, top stations, charts and the year filter follow the refuels", async ({
  page
}, testInfo) => {
  await gotoFuel(page);
  // The second refuel uses the station chip, which is preselected.
  await page.getByTestId("fuel-actions").getByRole("button", { name: "Add refuel" }).click();
  let form = dialog(page, "Add refuel");
  const chips = form.getByTestId("station-chips");
  await expect(chips.getByRole("radio", { name: "Circle K Synthetic Kvissentali" })).toBeChecked();
  await chooseChip(form, "95");
  await fillAmounts(form, "40", "70", "€1.750/L");
  await form.getByLabel("Date and time").fill("2026-04-02T18:40");
  await saveRefuel(page, form);
  await expect(rows(page)).toHaveCount(2, { timeout: MUTATION_TIMEOUT });

  // A third refuel at another new station, in the previous year.
  await page.getByTestId("fuel-actions").getByRole("button", { name: "Add refuel" }).click();
  form = dialog(page, "Add refuel");
  await chooseChip(form, "Other station…");
  await form.getByLabel("Chain").selectOption("neste");
  await form.getByLabel("Location").fill("Synthetic Pärnu mnt");
  await fillAmounts(form, "50", "90.50", "€1.810/L");
  await form.getByLabel("Date and time").fill("2025-11-20T12:00");
  await saveRefuel(page, form);
  await expect(rows(page)).toHaveCount(3, { timeout: MUTATION_TIMEOUT });

  // Newest first.
  await expect(rows(page).nth(0)).toContainText("2 Apr 2026");
  await expect(rows(page).nth(1)).toContainText("10 Mar 2026");
  await expect(rows(page).nth(2)).toContainText("Neste Synthetic Pärnu mnt");

  const summary = page.getByTestId("fuel-summary");
  await expect(summary.getByRole("region", { name: "Total spent" })).toContainText("€241.58");
  await expect(summary.getByRole("region", { name: "Litres" })).toContainText("135.32 L");
  // M12c: the count is a sub-line of Total spent; there is no card holding one number.
  await expect(summary.getByRole("region", { name: "Total spent" })).toContainText("3 refuels");
  await expect(summary.getByRole("region", { name: "Refuels" })).toHaveCount(0);
  await expect(summary).not.toContainText("Weighted by litres");
  // Weighted: €241.58 / 135.32 L.
  await expect(summary.getByRole("region", { name: "Average price" })).toContainText("€1.785/L");

  const top = page.getByTestId("top-station");
  await expect(top).toHaveCount(2);
  await expect(top.nth(0)).toContainText("Circle K Synthetic Kvissentali");
  await expect(top.nth(0)).toContainText("2 refuels");
  await expect(top.nth(0)).toContainText("€151.08");
  await expect(top.nth(0).getByRole("img", { name: "Circle K" })).toBeVisible();
  await expect(top.nth(1)).toContainText("Neste Synthetic Pärnu mnt");

  // Both charts, each with a table view; the price chart has a legend per grade.
  const charts = page.getByTestId("fuel-charts");
  await expect(charts.getByTestId("monthly-spending-chart")).toBeVisible();
  const price = charts.getByTestId("price-chart");
  await expect(price).toContainText("98");
  await expect(price).toContainText("95");
  const monthly = charts.getByTestId("monthly-spending-chart");
  await monthly.getByText("Show as table").click();
  const monthRows = monthly.locator("tbody tr");
  // Only the months with refuels; December to February have no bar, no value and no row.
  await expect(monthRows.locator("th")).toHaveText(["November 2025", "March 2026", "April 2026"]);
  await expect(monthly.locator("tbody")).not.toContainText("€0.00");
  // The axis stays continuous from November 2025 to April 2026.
  const chart = monthly.locator("svg.recharts-surface");
  await expect(chart).toContainText("Nov 25");
  await expect(chart).toContainText("Apr 26");
  await expect(monthly.locator(".recharts-bar-rectangle")).toHaveCount(3);
  await monthly.getByText("Show as table").click();
  if (layoutOf(testInfo) === "desktop") {
    // Side by side, the two plot areas and their "Show as table" links line up.
    const top = async (locator: Locator) => Math.round((await locator.boundingBox())?.y ?? -1);
    const monthlyPlot = await top(monthly.locator("svg.recharts-surface"));
    const pricePlot = await top(price.locator("svg.recharts-surface"));
    expect(Math.abs(monthlyPlot - pricePlot), "plot tops differ").toBeLessThanOrEqual(1);
    const monthlyLink = await top(monthly.getByText("Show as table"));
    const priceLink = await top(price.getByText("Show as table"));
    expect(Math.abs(monthlyLink - priceLink), "table links differ").toBeLessThanOrEqual(1);
  }
  await checkWidths(page, testInfo, "fuel-data");

  // The year filter narrows every statistic and the list.
  const years = page.getByTestId("fuel-year-filter");
  await expect(years.getByRole("link")).toHaveText(["All time", "2026", "2025"]);
  await expect(years.getByRole("link", { name: "All time" })).toHaveAttribute(
    "aria-current",
    "page"
  );
  await years.getByRole("link", { name: "2025" }).click();
  await expect(page).toHaveURL(/year=2025/);
  await expect(rows(page)).toHaveCount(1);
  await expect(summary.getByRole("region", { name: "Total spent" })).toContainText("€90.50");
  await expect(page.getByTestId("fuel-charts")).toHaveCount(0);
  await years.getByRole("link", { name: "All time" }).click();
  await expect(rows(page)).toHaveCount(3);
});

test("a refuel is edited, its station renamed and a refuel deleted", async ({ page }) => {
  await gotoFuel(page);
  const march = rows(page).filter({ hasText: "10 Mar 2026" });
  await march
    .getByRole("button", { name: "Edit refuel 10 Mar 2026, 09:15, Circle K Synthetic Kvissentali" })
    .click();
  const form = dialog(page, "Edit refuel");
  await expect(form.getByLabel("Total paid (EUR)")).toHaveValue("81.08");
  await expect(form.getByLabel("Date and time")).toHaveValue("2026-03-10T09:15");
  await fillAmounts(form, "45.32", "82", "€1.809/L");
  await saveRefuel(page, form, "Save changes");
  await expect(march).toContainText("€82.00", { timeout: MUTATION_TIMEOUT });

  // Rename Circle K's location; every refuel shows the new name.
  await page.getByRole("button", { name: "Manage stations" }).click();
  const stations = dialog(page, "Your stations");
  await stations.getByRole("button", { name: "Rename Circle K Synthetic Kvissentali" }).click();
  const rename = stations.getByRole("form", { name: "Rename Circle K Synthetic Kvissentali" });
  await rename.getByLabel("Location").fill("Synthetic Kvissentali tee");
  await rename.getByRole("button", { name: "Save name" }).click();
  await expect(stations).toBeHidden({ timeout: MUTATION_TIMEOUT });
  await expect(rows(page).filter({ hasText: "Circle K Synthetic Kvissentali tee" })).toHaveCount(
    2,
    { timeout: MUTATION_TIMEOUT }
  );

  // Delete the 2025 refuel (and its expense) after confirming.
  // Each Delete button has a unique accessible name: "Delete refuel <time>, <station>".
  await expect(page.getByRole("button", { name: /^Delete refuel / })).toHaveCount(3);
  await page
    .getByRole("button", {
      name: "Delete refuel 20 Nov 2025, 12:00, Neste Synthetic Pärnu mnt",
      exact: true
    })
    .click();
  const confirm = page.getByRole("alertdialog", { name: "Delete this refuel?" });
  await confirm.getByRole("button", { name: "Delete refuel" }).click();
  await expect(rows(page)).toHaveCount(2, { timeout: MUTATION_TIMEOUT });
  await expect(page.getByTestId("fuel-year-filter").getByRole("link")).toHaveText([
    "All time",
    "2026"
  ]);
});

test("History keeps standalone fuel expenses and never shows refuels", async ({ page }) => {
  await openPage(page, "/history");
  const timeline = page.getByTestId("history-timeline");
  await expect(timeline).toContainText("Synthetic canister fuel");
  await expect(timeline).not.toContainText("Circle K");
  await expect(timeline).not.toContainText("Kvissentali");

  // M7 follow-up: the category filter lists Fuel because a standalone fuel expense exists.
  const filterCategories = page.locator(
    'form[aria-label="History filters"] select[name="category"]'
  );
  await expect(filterCategories.locator("option", { hasText: /^Fuel$/ })).toHaveCount(1);

  // A new expense never offers Fuel (fuel spending is recorded through refuels).
  await page.getByRole("button", { name: "Add expense", exact: true }).click();
  const add = dialog(page, "Add expense");
  await expect(add.getByLabel("Category")).toHaveValue("maintenance");
  await expect(add.getByLabel("Category").locator("option", { hasText: /^Fuel$/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(add).toBeHidden();

  // Editing the standalone fuel expense keeps its category.
  await timeline
    .getByTestId("history-entry")
    .filter({ hasText: "Synthetic canister fuel" })
    .click();
  const detail = page.getByTestId("history-detail");
  await detail.getByRole("button", { name: "Edit expense" }).click();
  const edit = dialog(page, "Edit expense");
  await expect(edit.getByLabel("Category")).toHaveValue("fuel");
  await expect(edit.getByLabel("Category").locator("option", { hasText: /^Fuel$/ })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(edit).toBeHidden();
});

test("diesel offers only Diesel; an electric car records no refuels", async ({
  page
}, testInfo) => {
  await selectVehicle(page, "Synthetic M7 diesel car");
  await gotoFuel(page);
  await expect(page.getByTestId("fuel-empty")).toBeVisible();
  await page.getByTestId("fuel-actions").getByRole("button", { name: "Add refuel" }).click();
  const form = dialog(page, "Add refuel");
  await expect(form.getByRole("radio", { name: "Diesel" })).toBeChecked();
  await expect(form.getByRole("radio", { name: "98", exact: true })).toHaveCount(0);
  await expect(form.getByRole("radio", { name: "95", exact: true })).toHaveCount(0);
  // The owner's stations are shared between cars.
  await expect(
    form
      .getByTestId("station-chips")
      .getByRole("radio", { name: "Circle K Synthetic Kvissentali tee" })
  ).toBeChecked();
  await fillAmounts(form, "50", "85.50", "€1.710/L");
  await form.getByLabel("Date and time").fill("2026-05-04T08:00");
  await saveRefuel(page, form);
  await expect(rows(page)).toHaveCount(1, { timeout: MUTATION_TIMEOUT });
  await page.getByTestId("fuel-actions").getByRole("button", { name: "Add refuel" }).click();
  const second = dialog(page, "Add refuel");
  await fillAmounts(second, "40", "70", "€1.750/L");
  await second.getByLabel("Date and time").fill("2026-05-20T17:30");
  await saveRefuel(page, second);
  await expect(rows(page)).toHaveCount(2, { timeout: MUTATION_TIMEOUT });

  // Two refuels in one month: only the price chart, spanning the whole charts card.
  const charts = page.getByTestId("fuel-charts");
  await expect(charts.getByTestId("monthly-spending-chart")).toHaveCount(0);
  const price = charts.getByTestId("price-chart");
  await expect(price).toContainText("Diesel");
  const cardBox = await charts.boundingBox();
  const priceBox = await price.boundingBox();
  // The card has at most 20 px padding on each side.
  expect((priceBox?.width ?? 0) >= (cardBox?.width ?? 0) - 42).toBe(true);
  await checkWidths(page, testInfo, "fuel-single-chart");

  // This car's refuel expenses are not standalone fuel expenses: History offers no Fuel filter.
  await openPage(page, "/history");
  await expect(
    page
      .locator('form[aria-label="History filters"] select[name="category"]')
      .locator("option", { hasText: /^Fuel$/ })
  ).toHaveCount(0);

  await selectVehicle(page, "Synthetic M7 electric car");
  await gotoFuel(page);
  await expect(page.getByTestId("refuels-unsupported")).toContainText(
    "This vehicle is electric, so it has no refuels."
  );
  await expect(page.getByRole("button", { name: "Add refuel" })).toHaveCount(0);
  await checkWidths(page, testInfo, "fuel-electric");
  const menu = await openQuickActions(page, testInfo);
  await menu.getByRole("button", { name: /Add refuel/ }).click();
  await expect(dialog(page, "Add refuel").getByTestId("refuel-unsupported")).toContainText(
    "This vehicle is electric, so it has no refuels."
  );
  await page.keyboard.press("Escape");

  await selectVehicle(page, "Synthetic M7 petrol car");
});
