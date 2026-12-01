import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";

import { accountEmail, expectSecondaryGrid, signIn } from "./helpers";

// Milestone 5d: History panes, pagination and year headings; Maintenance action items; Overview
// card order; My Garage. Every value is synthetic (see seedM5dRecords in seed.ts).
//
// One synthetic account per project covers all four pages and signs in once per worker: Better
// Auth's sign-in limiter has no trusted client IP in tests, so the whole E2E run shares one bucket
// whose window restarts with every request (about 100 sign-ins per run). The session is saved per
// worker (a worker always serves a single project) and reused by every test in this file.
const storageState = join(
  tmpdir(),
  `mboard-e2e-m5d-${process.env.TEST_WORKER_INDEX ?? "main"}.json`
);
test.use({ storageState });

function baseUrl(testInfo: TestInfo): string {
  const url = testInfo.project.use.baseURL;
  if (!url) throw new Error("The Playwright baseURL is not configured.");
  return url;
}

test.beforeAll(async ({ browser }, testInfo) => {
  // Contexts inherit the project options, including the not yet written storage state.
  const context = await browser.newContext({
    baseURL: baseUrl(testInfo),
    storageState: { cookies: [], origins: [] }
  });
  const page = await context.newPage();
  await signIn(page, accountEmail("m5d", testInfo));
  await context.storageState({ path: storageState });
  await context.close();
});

const capture = process.env.MBOARD_CAPTURE_REVIEW === "1";

async function screenshot(page: Page, name: string) {
  if (capture)
    await page.screenshot({
      animations: "disabled",
      fullPage: true,
      path: `test-results/review-m5d-${name}.png`
    });
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(dimensions.scrollWidth, `${label} overflowed`).toBeLessThanOrEqual(dimensions.clientWidth);
}

/** The project width plus a 320 px phone, with optional review screenshots. */
async function checkWidths(page: Page, testInfo: TestInfo, fixture: string) {
  await expectNoHorizontalOverflow(page, `${testInfo.project.name} ${fixture}`);
  await screenshot(page, `${fixture}-${testInfo.project.name}`);
  const original = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 720 });
  await expectNoHorizontalOverflow(page, `320px ${fixture}`);
  if (testInfo.project.name === "mobile") await screenshot(page, `${fixture}-320`);
  if (original) await page.setViewportSize(original);
}

async function vehicleId(page: Page, model: string): Promise<string> {
  const vehicles = (await (await page.request.get("/api/v1/vehicles")).json()) as {
    data: Array<{ id: string; model: string }>;
  };
  const id = vehicles.data.find((vehicle) => vehicle.model === model)?.id;
  if (!id) throw new Error(`The synthetic vehicle ${model} is missing.`);
  return id;
}

type PaneGeometry = {
  list: { top: number; bottom: number; height: number };
  detail: { top: number; bottom: number; height: number };
  listOverflows: boolean;
  scrollY: number;
  documentHeight: number;
  viewportHeight: number;
};

async function paneGeometry(page: Page): Promise<PaneGeometry> {
  return page.evaluate(() => {
    const box = (id: string) => {
      const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      if (!element) throw new Error(`Missing ${id}`);
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, height: rect.height };
    };
    const list = document.querySelector<HTMLElement>('[data-testid="history-list-pane"]');
    return {
      list: box("history-list-pane"),
      detail: box("history-detail-pane"),
      listOverflows: (list?.scrollHeight ?? 0) > (list?.clientHeight ?? 0),
      scrollY: window.scrollY,
      documentHeight: document.documentElement.scrollHeight,
      viewportHeight: window.innerHeight
    };
  });
}

/**
 * From 1024 px the list and detail panes share one row with the same top and height (at least
 * 28 rem), fill the viewport below the header area and leave nothing below them except the main
 * bottom padding (2.5 rem), whether or not the page itself scrolls.
 */
async function expectEqualPanes(page: Page, label: string) {
  const geometry = await paneGeometry(page);
  expect(Math.abs(geometry.list.top - geometry.detail.top), label).toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.list.height - geometry.detail.height), label).toBeLessThanOrEqual(1);
  expect(geometry.list.height, label).toBeGreaterThanOrEqual(447);
  expect(geometry.listOverflows, `${label}: the list scrolls inside its pane`).toBe(true);
  const panesBottom = geometry.list.bottom + geometry.scrollY;
  expect(Math.abs(geometry.documentHeight - panesBottom - 40), label).toBeLessThanOrEqual(2);
  if (geometry.documentHeight <= geometry.viewportHeight + 1)
    // Without page scrolling the panes reach down to the bottom padding of the viewport.
    expect(
      Math.abs(geometry.viewportHeight - geometry.list.bottom - 40),
      label
    ).toBeLessThanOrEqual(2);
  return geometry;
}

/** The top of the year heading that is currently stuck, relative to its scroll container. */
async function stuckHeadingTop(heading: Locator, container: "pane" | "viewport") {
  return heading.evaluate((element, kind) => {
    const top = element.getBoundingClientRect().top;
    if (kind === "viewport") return top;
    const pane = element.closest('[data-testid="history-list-pane"]');
    return top - (pane?.getBoundingClientRect().top ?? 0);
  }, container);
}

test("History: equal-height panes, Show more, sticky year headings, row text and deep links", async ({
  page,
  playwright
}, testInfo) => {
  const desktop = testInfo.project.name === "desktop";
  await page.goto("/history");
  const id = await vehicleId(page, "Synthetic M5d car");

  const entries = page.getByTestId("history-entry");
  await expect(entries).toHaveCount(20);
  await expect(page.getByTestId("history-shown")).toHaveText("Showing 20 of 27 entries");
  // The costs line describes all 27 entries, not only the 20 loaded ones.
  await expect(page.getByTestId("history-costs")).toHaveText(
    "Recorded costs: €2,521.00 across 16 entries · 1 entry with unknown amount · all dates and categories"
  );
  // Year headings are real headings; 2024 is not loaded yet.
  await expect(page.getByRole("heading", { level: 2, name: "2026", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "2025", exact: true })).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 2, name: "2024", exact: true })).toHaveCount(0);

  // Row text: the performer leads when known; the same-day expense (created later) comes first.
  await expect(entries.nth(0)).toContainText("20 Oct 2026");
  await expect(entries.nth(0)).toContainText("Expense · Insurance · €20.00");
  await expect(entries.nth(1)).toContainText("Synthetic Kungla · 68,500 km · €448.00");
  await expect(
    entries.filter({ hasText: "Service event · 64,500 km · No cost recorded" })
  ).toHaveCount(1);
  // A long title is clamped to two lines; the full text stays in the accessible name.
  const long = entries.filter({ hasText: "Synthetic very long work description" });
  await expect(long).toHaveAccessibleName(
    /full text stays in the detail view and the accessible name/
  );
  const clamp = await long.locator(".line-clamp-2").evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      clamp: style.getPropertyValue("-webkit-line-clamp"),
      height: element.clientHeight,
      lineHeight: Number.parseFloat(style.lineHeight)
    };
  });
  expect(clamp.clamp).toBe("2");
  expect(clamp.height).toBeLessThanOrEqual(2 * clamp.lineHeight + 1);

  const detailPrompt = page.getByTestId("history-detail-prompt");
  if (desktop) {
    await expect(detailPrompt).toHaveText("Select an entry to see its details");
    await expectEqualPanes(page, "1440 × 900");
    // The list scrolls on its own; the page and the detail pane stay put.
    const list = page.getByTestId("history-list-pane");
    const before = await paneGeometry(page);
    await list.evaluate((element) => (element.scrollTop = 250));
    const after = await page.evaluate(() => window.scrollY);
    expect(after).toBe(before.scrollY);
    expect(
      await page.getByTestId("history-detail-pane").evaluate((element) => element.scrollTop)
    ).toBe(0);
    // The 2026 heading sticks to the top of the list pane while its entries scroll beneath it.
    const year2026 = page.getByRole("heading", { level: 2, name: "2026", exact: true });
    expect(Math.abs(await stuckHeadingTop(year2026, "pane"))).toBeLessThanOrEqual(1);
    // Further down, the 2025 heading has pushed it away and sticks instead.
    const year2025 = page.getByRole("heading", { level: 2, name: "2025", exact: true });
    await list.evaluate((element) => {
      const heading = [...element.querySelectorAll("h2")].find(
        (node) => node.textContent === "2025"
      );
      const natural =
        (heading?.getBoundingClientRect().top ?? 0) -
        element.getBoundingClientRect().top +
        element.scrollTop;
      element.scrollTop = natural + 200;
    });
    expect(Math.abs(await stuckHeadingTop(year2025, "pane"))).toBeLessThanOrEqual(1);
    expect(await stuckHeadingTop(year2026, "pane")).toBeLessThan(-1);
    await list.evaluate((element) => (element.scrollTop = 0));
    await screenshot(page, "history-desktop");

    // At the 1024 px breakpoint (shorter window) the page scrolls but the panes stay equal.
    await page.setViewportSize({ width: 1024, height: 768 });
    await expectEqualPanes(page, "1024 × 768");
    await screenshot(page, "history-1024");
    await page.setViewportSize({ width: 1440, height: 900 });
  } else {
    await expect(detailPrompt).toBeHidden();
    // Phones and tablets: the heading sticks below the phone header (64 px) or at the top.
    const expectedTop = testInfo.project.name === "mobile" ? 64 : 0;
    const year2026 = page.getByRole("heading", { level: 2, name: "2026", exact: true });
    await year2026.evaluate((element, top) => {
      const y = element.getBoundingClientRect().top + window.scrollY;
      window.scrollTo(0, y - top + 300);
    }, expectedTop);
    expect(
      Math.abs((await stuckHeadingTop(year2026, "viewport")) - expectedTop)
    ).toBeLessThanOrEqual(1);
    await page.evaluate(() => window.scrollTo(0, 0));
    await screenshot(page, `history-${testInfo.project.name}`);
  }

  // "Show more" by keyboard: seven more entries, a polite announcement, focus on the first one.
  const showMore = page.getByRole("button", { name: "Show more" });
  await expect(showMore).toBeEnabled();
  await showMore.focus();
  await page.keyboard.press("Enter");
  await expect(entries).toHaveCount(27);
  const announcement = page.getByTestId("history-announcement");
  await expect(announcement).toHaveAttribute("aria-live", "polite");
  await expect(announcement).toHaveText("Loaded 7 more entries. Showing 27 of 27 entries.");
  await expect(showMore).toHaveCount(0);
  await expect(page.getByTestId("history-shown")).toHaveText("Showing 27 of 27 entries");
  await expect(entries.nth(20)).toBeFocused();
  await expect(page.getByRole("heading", { level: 2, name: "2024", exact: true })).toHaveCount(1);

  // Previous owners stay after the timeline and "Show more", collapsed.
  const previous = page.getByTestId("previous-owners");
  await expect(
    previous.getByRole("button", { name: "Previous owners · 2 known jobs" })
  ).toHaveAttribute("aria-expanded", "false");
  expect(
    await page
      .getByTestId("history-timeline")
      .evaluate(
        (timeline) =>
          timeline.compareDocumentPosition(
            document.querySelector('[data-testid="previous-owners"]') as Node
          ) & Node.DOCUMENT_POSITION_FOLLOWING
      )
  ).toBeTruthy();
  await expect(previous.getByTestId("previous-owner-entry").first()).toBeHidden();

  // Selecting a loaded entry keeps the loaded pages (soft navigation).
  const older = entries.nth(22);
  const olderText = (await older.textContent()) ?? "";
  await older.click();
  await expect(page).toHaveURL(/entry=/);
  const detail = page.getByTestId("history-detail");
  await expect(detail).toBeVisible();
  if (desktop) {
    await expect(entries).toHaveCount(27);
    await expect(entries.nth(22)).toHaveAttribute("aria-current", "true");
    // Selecting another entry returns the detail pane to its top.
    await entries.filter({ hasText: "Synthetic service 2" }).first().click();
    await expect(detail).toContainText("Synthetic note line 30");
    const pane = page.getByTestId("history-detail-pane");
    expect(await pane.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
      true
    );
    await pane.evaluate((element) => (element.scrollTop = 300));
    await entries.nth(0).click();
    await expect(detail.getByRole("heading", { name: "€20.00" })).toBeVisible();
    await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBe(0);
    await expectEqualPanes(page, "with a selected entry");
  } else {
    await page.getByRole("link", { name: "Back to history" }).click();
    await expect(page.getByRole("list", { name: "History timeline" })).toBeVisible();
    await expect(entries).toHaveCount(27);
    expect(olderText.length).toBeGreaterThan(0);
  }

  // Deep link to an entry beyond the first page: its detail loads directly.
  const api = (await (
    await page.request.get(`/api/v1/vehicles/${id}/history?limit=100`)
  ).json()) as {
    data: Array<{
      key: string;
      kind: string;
      event?: { workItems: Array<{ description: string }> };
    }>;
    meta: { nextCursor: string | null; totalCount: number; version: string };
  };
  expect(api.data).toHaveLength(27);
  expect(api.meta).toMatchObject({ nextCursor: null, totalCount: 27 });
  const deep = api.data.slice(20).find((entry) => entry.kind === "event");
  if (!deep?.event) throw new Error("No event beyond the first page.");
  await page.goto(`/history?entry=${encodeURIComponent(deep.key)}`);
  await expect(detail).toContainText(deep.event.workItems[0]?.description ?? "missing");
  await expect(entries).toHaveCount(20);
  if (desktop) await expectEqualPanes(page, "deep link");
  await screenshot(page, `history-deep-link-${testInfo.project.name}`);

  // The paginated API: cursors, validation and anonymous denial.
  const first = await page.request.get(`/api/v1/vehicles/${id}/history`);
  expect(first.headers()["cache-control"]).toContain("no-store");
  const firstBody = (await first.json()) as typeof api;
  expect(firstBody.data).toHaveLength(20);
  const second = (await (
    await page.request.get(
      `/api/v1/vehicles/${id}/history?cursor=${encodeURIComponent(firstBody.meta.nextCursor ?? "")}`
    )
  ).json()) as typeof api;
  expect([...firstBody.data, ...second.data].map((entry) => entry.key)).toEqual(
    api.data.map((entry) => entry.key)
  );
  const invalidCursor = await page.request.get(`/api/v1/vehicles/${id}/history?cursor=page-2`);
  expect(invalidCursor.status()).toBe(400);
  expect(((await invalidCursor.json()) as { error: { code: string } }).error.code).toBe(
    "invalid_cursor"
  );
  expect((await page.request.get(`/api/v1/vehicles/${id}/history?limit=101`)).status()).toBe(400);
  expect((await page.request.get(`/api/v1/vehicles/not-a-uuid/history`)).status()).toBe(400);
  // Request contexts inherit the saved session too; this one is explicitly signed out.
  const anonymous = await playwright.request.newContext({
    baseURL: baseUrl(testInfo),
    storageState: { cookies: [], origins: [] }
  });
  expect((await anonymous.get(`/api/v1/vehicles/${id}/history`)).status()).toBe(401);
  await anonymous.dispose();
  await checkWidths(page, testInfo, "history-deep-link");

  // Another owner cannot read this vehicle's pages, even with a valid cursor. (Desktop only, to
  // keep the run's shared sign-in budget; the service-level isolation is in the PostgreSQL suite.)
  if (!desktop) return;
  await page.context().clearCookies();
  await signIn(page, accountEmail("m5d-other", testInfo));
  const foreign = await page.request.get(
    `/api/v1/vehicles/${id}/history?cursor=${encodeURIComponent(firstBody.meta.nextCursor ?? "")}`
  );
  expect(foreign.status()).toBe(404);
  const own = await vehicleId(page, "Synthetic other owner car");
  const forgedCursor = await page.request.get(
    `/api/v1/vehicles/${own}/history?cursor=${encodeURIComponent(firstBody.meta.nextCursor ?? "")}`
  );
  expect(forgedCursor.status()).toBe(200);
  expect(((await forgedCursor.json()) as typeof api).data).toEqual([]);
});

test("Maintenance: Issues and Tasks, priority order, badges and keyboard-expandable rows", async ({
  page
}, testInfo) => {
  const desktop = testInfo.project.name === "desktop";
  await page.goto("/maintenance");
  const panel = page.locator("#action-items");
  await expect(panel.getByLabel("Type")).toHaveCount(0);
  await expect(panel.getByLabel("Status")).toHaveValue("active");
  const issues = panel.getByTestId("action-column-issue");
  const tasks = panel.getByTestId("action-column-task");
  const toggle = panel.getByTestId("action-kind-switch");
  const titles = (column: Locator) =>
    column.getByTestId("action-item-toggle").locator(".font-medium").allTextContents();

  if (desktop) {
    await expect(toggle).toBeHidden();
    await expect(issues.getByRole("heading", { name: "Issues (3)" })).toBeVisible();
    await expect(tasks.getByRole("heading", { name: "Tasks (4)" })).toBeVisible();
    const [left, right] = [await issues.boundingBox(), await tasks.boundingBox()];
    expect(Math.round(left?.y ?? -1)).toBe(Math.round(right?.y ?? -2));
    expect((right?.x ?? 0) > (left?.x ?? 0) + (left?.width ?? 0) - 1).toBe(true);
  } else {
    const issuesButton = toggle.getByRole("button", { name: "Issues (3)" });
    const tasksButton = toggle.getByRole("button", { name: "Tasks (4)" });
    await expect(issuesButton).toHaveAttribute("aria-pressed", "true");
    await expect(tasksButton).toHaveAttribute("aria-pressed", "false");
    await expect(issues).toBeVisible();
    await expect(tasks).toBeHidden();
  }

  // Priority high → low, then the nearest deadline (none last), then newest first.
  expect(await titles(issues)).toEqual([
    "Synthetic high brake squeal",
    "Synthetic medium rattle",
    "Synthetic low scratch"
  ]);
  expect(await titles(tasks)).toEqual([
    "Synthetic high inspection booking",
    "Synthetic medium tyre booking",
    "Synthetic medium newer wax",
    "Synthetic medium older wash"
  ]);
  const issueRows = issues.getByTestId("action-item");
  await expect(issueRows.getByTestId("priority-badge")).toHaveText([
    "Priority: High",
    "Priority: Medium",
    "Priority: Low"
  ]);
  const high = issueRows.nth(0).getByTestId("priority-badge");
  await expect(high).toHaveCSS("color", "rgb(248, 113, 113)");
  const issueToggles = issues.getByTestId("action-item-toggle");
  await expect(issueToggles.nth(0)).toContainText("Deadline 10 Dec 2026");
  await expect(issueToggles.nth(1)).toContainText("In progress");
  // An open item without a deadline shows only its title and badge.
  await expect(issueToggles.nth(2)).toHaveAccessibleName(/^Synthetic low scratch\s*Priority: Low$/);
  await screenshot(page, `actions-${testInfo.project.name}`);

  // Rows expand in place by keyboard, one at a time.
  const brake = issueRows.nth(0).getByTestId("action-item-toggle");
  const brakeDetails = issueRows.nth(0).getByTestId("action-item-details");
  await expect(brake).toBeEnabled();
  await expect(brake).toHaveAttribute("aria-expanded", "false");
  await expect(brakeDetails).toBeHidden();
  await brake.focus();
  await page.keyboard.press("Enter");
  await expect(brake).toHaveAttribute("aria-expanded", "true");
  await expect(brakeDetails).toContainText("Synthetic note: squeal when cold.");
  await expect(brakeDetails).toContainText("Estimated €120.00 (not an expense)");
  for (const name of ["Edit", "Close", "Delete"])
    await expect(brakeDetails.getByRole("button", { name, exact: true })).toBeVisible();
  await expect(brakeDetails.getByText("Attachments (0)")).toBeVisible();
  await screenshot(page, `actions-expanded-${testInfo.project.name}`);
  await page.keyboard.press("Space");
  await expect(brake).toHaveAttribute("aria-expanded", "false");
  await expect(brakeDetails).toBeHidden();
  await page.keyboard.press("Enter");
  const rattle = issueRows.nth(1).getByTestId("action-item-toggle");
  await rattle.focus();
  await page.keyboard.press("Enter");
  await expect(rattle).toHaveAttribute("aria-expanded", "true");
  await expect(brake).toHaveAttribute("aria-expanded", "false");

  if (!desktop) {
    // The switch by keyboard shows the tasks instead.
    const tasksButton = toggle.getByRole("button", { name: "Tasks (4)" });
    await tasksButton.focus();
    await page.keyboard.press("Enter");
    await expect(tasksButton).toHaveAttribute("aria-pressed", "true");
    await expect(tasks).toBeVisible();
    await expect(issues).toBeHidden();
  }

  // The status filter applies to both lists.
  await panel.getByLabel("Status").selectOption("completed");
  await expect(tasks.getByTestId("action-item")).toHaveCount(1);
  await expect(tasks.getByTestId("action-item")).toContainText("Synthetic completed polish");
  await expect(tasks.getByTestId("action-item-toggle")).toContainText("Completed");
  await expect(issues).toContainText("No issues match this status.");
  if (!desktop) {
    await expect(toggle.getByRole("button", { name: "Issues (0)" })).toBeVisible();
    await expect(toggle.getByRole("button", { name: "Tasks (1)" })).toBeVisible();
  }
  await panel.getByLabel("Status").selectOption("active");
  await checkWidths(page, testInfo, "actions");
});

test("Overview: Next service | Open action items, then Recent history at full width", async ({
  page
}, testInfo) => {
  await page.goto("/");
  // M6 follow-up: the 12 V battery is a primary card, no longer in the secondary grid.
  await expect(
    page.getByTestId("primary-metrics").getByRole("region", { name: "12 V battery" })
  ).toBeVisible();
  await expectSecondaryGrid(page, testInfo, [
    "overview-maintenance",
    "overview-action-items",
    "overview-history"
  ]);
  // Recent history: one line per entry (date, title, cost when known).
  const entries = page.getByTestId("overview-history-entry");
  expect(await entries.count()).toBeGreaterThan(0);
  for (const entry of await entries.all()) {
    const link = entry.getByRole("link");
    const box = await link.boundingBox();
    expect(box?.height ?? 0).toBeLessThanOrEqual(48);
  }
  // The top three open items (priority, then deadline), each with the shared priority badge.
  const items = page.getByTestId("overview-action-item");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("Synthetic high inspection booking");
  await expect(items.nth(1)).toContainText("Synthetic high brake squeal");
  await expect(items.nth(2)).toContainText("Synthetic medium tyre booking");
  await expect(items.getByTestId("priority-badge")).toHaveText([
    "Priority: High",
    "Priority: High",
    "Priority: Medium"
  ]);
  await expect(items.first()).not.toContainText("High priority");
  // Measurement ages: relative while newer than seven days, otherwise the date; the exact
  // Tallinn time is the <time> tooltip and in the screen-reader text.
  // M6: fuel and range share one card, so one age covers both when measured together.
  const times = page.getByTestId("primary-metrics").getByTestId("measurement-time");
  expect(await times.count()).toBeGreaterThanOrEqual(2);
  for (const time of await times.all()) {
    const dateTime = (await time.getAttribute("datetime")) ?? "";
    const age = Date.now() - new Date(dateTime).getTime();
    await expect(time).toHaveText(
      age < 7 * 24 * 60 * 60_000 ? /^(just now|\d+ (min|h|d) ago)$/ : /^\d{1,2} \w{3} \d{4}$/
    );
    await expect(time).toHaveAttribute(
      "title",
      /^\d{1,2} \w{3} \d{4}, \d{2}:\d{2} \(Tallinn time\)$/
    );
  }
  await expect(page.getByRole("region", { name: "Fuel" })).toContainText(/Tallinn time/);
  await checkWidths(page, testInfo, "overview");
});

test("Shell: the logo links to Overview and enabled buttons show the pointer cursor", async ({
  page
}, testInfo) => {
  const mobile = testInfo.project.name === "mobile";
  await page.goto("/history");
  const logo = page.getByRole("link", { name: "MBoard, go to Overview" });
  await expect(logo).toHaveCount(1);
  await expect(logo).toBeVisible();
  await logo.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();

  // One global base rule: enabled buttons and button-like controls get the pointer cursor.
  const trigger = mobile
    ? page.getByRole("button", { name: "Open quick actions" })
    : page.getByRole("button", { name: "Quick actions", exact: true });
  await expect(trigger).toHaveCSS("cursor", "pointer");
  await trigger.click();
  const menu = page.getByRole("dialog", { name: "Quick actions" });
  await expect(menu.getByRole("button", { name: /Record odometer/ })).toHaveCSS(
    "cursor",
    "pointer"
  );
  // Disabled actions do not.
  const disabled = menu.getByRole("button", { name: /Add refuel/ });
  await expect(disabled).toBeDisabled();
  await expect(disabled).not.toHaveCSS("cursor", "pointer");
  await page.keyboard.press("Escape");
  await page.goto("/maintenance");
  await expect(page.getByRole("button", { name: "Log maintenance" })).toHaveCSS(
    "cursor",
    "pointer"
  );
});

test("My Garage: vehicles first and a collapsed Add vehicle form with a keyboard focus flow", async ({
  page
}, testInfo) => {
  await page.goto("/settings");
  const garage = page.locator('section[aria-labelledby="garage-heading"]');
  // The selected vehicle first (it was created after "Synthetic other car"), then the other
  // active one; archived vehicles last.
  await expect(garage.getByRole("heading", { level: 3 })).toHaveText([
    "Synthetic M5d car",
    "Synthetic other car",
    "Synthetic archived car"
  ]);
  const add = garage.getByRole("button", { name: "Add vehicle", exact: true });
  const form = garage.getByRole("form", { name: "New vehicle" });
  await expect(add).toHaveAttribute("aria-expanded", "false");
  await expect(form).toBeHidden();
  const [first, button, archived] = [
    await garage.getByRole("heading", { name: "Synthetic other car" }).boundingBox(),
    await add.boundingBox(),
    await garage.getByRole("heading", { name: "Synthetic archived car" }).boundingBox()
  ];
  expect((button?.y ?? 0) > (first?.y ?? 0)).toBe(true);
  expect((archived?.y ?? 0) > (button?.y ?? 0)).toBe(true);
  await screenshot(page, `garage-${testInfo.project.name}`);

  // Below 768 px the button spans the available width (also at 320 px); from 768 px it does not.
  const widths = async () => ({
    button: (await add.boundingBox())?.width ?? 0,
    section: (await garage.getByTestId("add-vehicle").boundingBox())?.width ?? -10
  });
  const ownWidths = await widths();
  if (testInfo.project.name === "mobile") {
    expect(Math.abs(ownWidths.button - ownWidths.section)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 320, height: 720 });
    const narrow = await widths();
    expect(Math.abs(narrow.button - narrow.section)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 390, height: 844 });
  } else expect(ownWidths.button).toBeLessThan(ownWidths.section / 2);

  // Opening moves focus into the form; Escape closes it and returns focus to the button.
  await expect(add).toBeEnabled();
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(add).toHaveAttribute("aria-expanded", "true");
  await expect(form).toBeVisible();
  await expect(form.getByLabel("Model *")).toBeFocused();
  await screenshot(page, `garage-open-${testInfo.project.name}`);
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(add).toBeFocused();
  // Cancel does the same.
  await page.keyboard.press("Space");
  await expect(form.getByLabel("Model *")).toBeFocused();
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();
  await expect(add).toBeFocused();

  // A successful add closes the form and returns focus to the button.
  await page.keyboard.press("Enter");
  await form.getByLabel("Model *").fill("Synthetic added car");
  await form.getByRole("button", { name: "Save new vehicle" }).click();
  await expect(garage.getByRole("heading", { name: "Synthetic added car" })).toBeVisible();
  await expect(form).toBeHidden();
  await expect(add).toHaveAttribute("aria-expanded", "false");
  await expect(add).toBeFocused();
  await expect(garage.getByText("Saved successfully.")).toBeVisible();
  await checkWidths(page, testInfo, "garage");
});
