import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { accountEmail, expectSecondaryGrid, reloadPage, reviewScreenshot, signIn } from "./helpers";

function localInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(dimensions.scrollWidth, `${label} overflowed`).toBeLessThanOrEqual(dimensions.clientWidth);
}

/** Checks the project width, then a 320 px phone, with opt-in review screenshots. */
async function checkWidths(page: Page, testInfo: TestInfo, fixture: string) {
  await expectNoHorizontalOverflow(page, `${testInfo.project.name} ${fixture}`);
  await reviewScreenshot(page, `m4-${fixture}-${testInfo.project.name}`);
  const original = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 720 });
  await reloadPage(page);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await expectNoHorizontalOverflow(page, `320px ${fixture}`);
  if (testInfo.project.name === "mobile") await reviewScreenshot(page, `m4-${fixture}-320`);
  if (original) await page.setViewportSize(original);
}

/** Header: a small "Manage vehicle" link everywhere; the Quick actions button only from md. */
async function expectHeaderActions(page: Page, testInfo: TestInfo) {
  const main = page.getByRole("main");
  const header = page.getByTestId("page-header-actions");
  const manage = header.getByRole("link", { name: "Manage vehicle", exact: true });
  await expect(manage).toBeVisible();
  await expect(manage).toHaveAttribute("href", "/settings");
  await expect(main.getByRole("heading", { name: "Vehicle actions" })).toHaveCount(0);
  await expect(main.getByRole("link", { name: "Manage vehicle and odometer" })).toHaveCount(0);
  const desktopTrigger = header.getByRole("button", { name: "Quick actions", exact: true });
  if (testInfo.project.name === "mobile") {
    await expect(desktopTrigger).toBeHidden();
    await expect(page.getByRole("button", { name: "Open quick actions" })).toBeVisible();
  } else await expect(desktopTrigger).toBeVisible();
}

function quickActionsTrigger(page: Page, testInfo: TestInfo) {
  return testInfo.project.name === "mobile"
    ? page.getByRole("button", { name: "Open quick actions" })
    : page.getByRole("button", { name: "Quick actions", exact: true });
}

async function openQuickActionsWithKeyboard(page: Page, testInfo: TestInfo) {
  const trigger = quickActionsTrigger(page, testInfo);
  await trigger.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("dialog", { name: "Quick actions" });
  await expect(menu).toBeVisible();
  return { trigger, menu };
}

async function expectQuickActionMenu(page: Page, testInfo: TestInfo) {
  const { trigger, menu } = await openQuickActionsWithKeyboard(page, testInfo);
  await expect(menu).toContainText(
    "Record a new entry for the selected vehicle. More actions will be added over time."
  );
  await expect(menu).not.toContainText(/approved milestones/);
  await expect(menu.getByRole("button", { name: /Record odometer/ })).toBeEnabled();
  // M5a enables three record actions and M6 the Tire switch; the two later-milestone actions
  // stay disabled.
  for (const name of [
    /Log maintenance/,
    /Add expense/,
    /Add action item/,
    /Tire switch/,
    /Add refuel/
  ])
    await expect(menu.getByRole("button", { name })).toBeEnabled();
  // M7 enabled Add refuel; only Add photo still waits for its milestone.
  const unavailable = menu.getByRole("button").filter({ hasText: /Available in Milestone \d+/ });
  await expect(unavailable).toHaveCount(1);
  await expect(unavailable).toBeDisabled();
  await expect(unavailable).toContainText("Add photo");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
}

test("empty garage keeps onboarding and disables Record odometer with a reason", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("overview-empty", testInfo));
  await expect(page.getByRole("heading", { name: "Your garage is empty" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Add your first vehicle" })).toBeVisible();
  if (testInfo.project.name === "mobile") {
    const { menu } = await openQuickActionsWithKeyboard(page, testInfo);
    const record = menu.getByRole("button", { name: /Record odometer/ });
    await expect(record).toBeDisabled();
    await expect(record).toContainText("Add or select a vehicle first");
    for (const name of [/Log maintenance/, /Add expense/, /Add action item/, /Tire switch/]) {
      const action = menu.getByRole("button", { name });
      await expect(action).toBeDisabled();
      await expect(action).toContainText("Add or select a vehicle first");
    }
    await page.keyboard.press("Escape");
  }
  await checkWidths(page, testInfo, "empty");
});

test("manual vehicle shows only the odometer and records a reading from quick actions", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("overview-manual", testInfo));
  const main = page.getByRole("main");
  await expect(page.getByTestId("mode-badge")).toHaveText("Manual");
  // M6: the odometer and the Current tire setup card (no fuel card for a manual vehicle).
  await expect(page.getByTestId("primary-metrics").locator(":scope > section")).toHaveCount(2);
  await expect(page.getByRole("region", { name: "Current tire setup" })).toContainText(
    "No tire set is recorded on the car."
  );
  await expect(page.getByRole("region", { name: "Odometer" })).toContainText("64,000 km");
  // M5d: a reading seven days or older shows its date only; the exact Tallinn time is the
  // <time> tooltip and part of the screen-reader text.
  const odometerTime = page
    .getByRole("region", { name: "Odometer" })
    .getByTestId("measurement-time");
  await expect(odometerTime).toHaveText("10 Jan 2026");
  await expect(odometerTime).toHaveAttribute("datetime", "2026-01-10T10:00:00.000Z");
  await expect(odometerTime).toHaveAttribute("title", "10 Jan 2026, 12:00 (Tallinn time)");
  // M6 follow-up: the source and the age share one line, "Manual (10 Jan 2026)", without a
  // " · " separator.
  const odometerCard = page.getByRole("region", { name: "Odometer" });
  await expect(odometerCard.getByText("Manual (10 Jan 2026)", { exact: true })).toBeVisible();
  await expect(odometerCard).not.toContainText(" · ");
  await expect(page.getByText("Your car at a glance", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Odometer" })).toContainText(
    "Manual reading, at 10 Jan 2026, 12:00 Tallinn time"
  );
  await expect(page.getByRole("region", { name: "Fuel" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Range" })).toHaveCount(0);
  await expect(page.getByTestId("battery-section")).toHaveCount(0);
  await expect(page.getByTestId("connection-status")).toHaveCount(0);
  // M10a: the hero links to the Factory Specification (deferred in M4); without factory data
  // there is no image (and the Overview never shows a paint line since the M10a follow-up).
  await expect(main.getByRole("link", { name: /Factory specification/i })).toHaveAttribute(
    "href",
    "/factory-specification"
  );
  await expect(page.getByTestId("vehicle-paint")).toHaveCount(0);
  await expect(page.getByTestId("hero-image")).toHaveCount(0);
  await expect(main).not.toContainText(
    /CarData|Synthetic mock|Next custom service|Active tire set/
  );
  await expectHeaderActions(page, testInfo);
  // A manual vehicle without schedules: only the compact setup card, no battery card.
  await expectSecondaryGrid(page, testInfo, ["overview-maintenance"]);
  await expect(page.getByTestId("overview-maintenance")).toContainText(
    "Set up maintenance schedules"
  );

  await expectQuickActionMenu(page, testInfo);

  const { trigger, menu } = await openQuickActionsWithKeyboard(page, testInfo);
  await menu.getByRole("button", { name: /Record odometer/ }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Record odometer" });
  await expect(dialog).toBeVisible();
  const km = dialog.getByLabel("Kilometres");
  const measuredAt = dialog.getByLabel("Measured at");
  await expect(km).toBeFocused();
  await expect(measuredAt).toHaveValue(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

  await km.fill("64100");
  await measuredAt.fill(localInputValue(new Date(Date.now() + 2 * 24 * 60 * 60_000)));
  await km.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("The reading was not saved");

  await measuredAt.fill(localInputValue(new Date(Date.now() - 60_000)));
  await km.focus();
  await km.press("Enter");
  await expect(dialog.getByText("Reading recorded.")).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page.getByRole("region", { name: "Odometer" })).toContainText("64,100 km");
  await expect(page.getByRole("region", { name: "Odometer" })).toContainText(
    /Manual \((just now|\d+ min ago)\)/
  );
  // A reading newer than seven days shows a relative age only.
  await expect(odometerTime).toHaveText(/^(just now|\d+ min ago)$/);
  await expect(odometerTime).toHaveAttribute(
    "title",
    /^\d{1,2} \w{3} \d{4}, \d{2}:\d{2} \(Tallinn time\)$/
  );

  await checkWidths(page, testInfo, "manual");
});

/** Grid columns of the primary cards at the current viewport. */
async function primaryColumns(page: Page): Promise<number> {
  return page
    .getByTestId("primary-metrics")
    .evaluate(
      (element) => getComputedStyle(element).gridTemplateColumns.split(" ").filter(Boolean).length
    );
}

test("mock connection shows synthetic labelling and four primary cards including the 12 V battery", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("overview-mock", testInfo));
  const main = page.getByRole("main");
  await expect(page.getByTestId("mode-badge")).toHaveText("Synthetic mock");
  await expect(page.getByTestId("connection-status")).toContainText(
    "Synthetic mock · snapshots only · last successful sync"
  );
  // M6 follow-up: one neutral subtitle; the mock provenance stays on the badge and the values.
  await expect(main.getByText("Your car at a glance", { exact: true })).toBeVisible();
  await expect(main).not.toContainText(/These are not BMW data/);
  // Odometer, Fuel (fuel and range merged), Current tire setup and 12 V battery.
  const cards = page.getByTestId("primary-metrics").locator(":scope > section");
  await expect(cards).toHaveCount(4);
  expect(
    await cards.evaluateAll((elements) => elements.map((element) => element.ariaLabel))
  ).toEqual(["Odometer", "Fuel", "Current tire setup", "12 V battery"]);
  const fuel = page.getByRole("region", { name: "Fuel" });
  await expect(fuel).toContainText("31 L (≈ 60 %)");
  await expect(fuel).toContainText("250 km range");
  await expect(fuel).toContainText("Percentage estimated from tank capacity");
  await expect(fuel).toContainText(
    /Synthetic mock \((just now|\d+ (min|h|d) ago|\d{1,2} \w{3} \d{4})\)/
  );
  await expect(page.getByTestId("primary-metrics")).not.toContainText(" · ");
  await expect(page.getByRole("region", { name: "Range" })).toHaveCount(0);
  await expect(main).not.toContainText(/BMW REST|BMW MQTT|Stale|BMW-reported/);
  await expect(main).not.toContainText(/Next custom service|Active tire set/);
  // M10a: the Factory specification link is part of the hero.
  await expect(main.getByRole("link", { name: /Factory specification/i })).toHaveCount(1);

  // M6 follow-up: the battery is the fourth primary card, with only the values that exist (the
  // mock reports voltage only) and the same card pattern as the others.
  const battery = page.getByRole("region", { name: "12 V battery" });
  await expect(battery).toHaveAttribute("data-testid", "battery-section");
  await expect(battery).toContainText("12.4 V");
  await expect(battery).not.toContainText("State of charge");
  await expect(battery).not.toContainText("Condition");
  await expect(battery).not.toContainText("No battery measurement");
  await expect(battery.getByTestId("measurement-time")).toHaveCount(1);
  await expectHeaderActions(page, testInfo);
  // The secondary grid no longer holds the battery.
  await expectSecondaryGrid(page, testInfo, ["overview-maintenance"]);

  const boxes = await cards.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { x: Math.round(rect.x), y: Math.round(rect.y) };
    })
  );
  // One column on phones, 2 × 2 at the 768 px tablet, all four side by side at 1440 px.
  if (testInfo.project.name === "mobile") {
    expect(new Set(boxes.map(({ y }) => y)).size).toBe(4);
    expect(new Set(boxes.map(({ x }) => x)).size).toBe(1);
  } else if (testInfo.project.name === "tablet") {
    expect(boxes[0]?.y).toBe(boxes[1]?.y);
    expect(boxes[2]?.y).toBe(boxes[3]?.y);
    expect((boxes[2]?.y ?? 0) > (boxes[0]?.y ?? 0)).toBe(true);
  } else expect(new Set(boxes.map(({ y }) => y)).size).toBe(1);

  // Column count per breakpoint: four from 1280 px, 2 × 2 from 768 px, one on phones.
  if (testInfo.project.name === "desktop") {
    const original = page.viewportSize();
    for (const [width, columns] of [
      [1440, 4],
      [1280, 4],
      [1024, 2],
      [768, 2],
      [390, 1],
      [320, 1]
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      expect(await primaryColumns(page), `${width}px`).toBe(columns);
      await expectNoHorizontalOverflow(page, `${width}px primary cards`);
      if ([1440, 1024, 390].includes(width))
        await reviewScreenshot(page, `m6f-overview-mock-${width}`);
    }
    if (original) await page.setViewportSize(original);
  }

  await expectQuickActionMenu(page, testInfo);
  await checkWidths(page, testInfo, "mock");
});

test("disconnected mock keeps last received values under one disconnected status line", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("overview-disconnected", testInfo));
  await expect(page.getByTestId("mode-badge")).toHaveText("Synthetic mock");
  const status = page.getByTestId("connection-status");
  await expect(status).toHaveText(
    /^Disconnected \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} · last successful sync \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} · showing last received values$/
  );
  const main = page.getByRole("main");
  await expect(main.getByText(/Disconnected/)).toHaveCount(1);
  await expect(main).not.toContainText(/Historical|values received before/);
  await expect(main.getByText("Your car at a glance", { exact: true })).toBeVisible();
  const fuel = page.getByRole("region", { name: "Fuel" });
  await expect(fuel).toContainText("31 L");
  await expect(fuel).toContainText("Synthetic mock");
  await expect(fuel).toContainText("250 km range");
  // M6 follow-up: the retained battery voltage is the fourth primary card.
  await expect(page.getByTestId("primary-metrics").locator(":scope > section")).toHaveCount(4);
  await expect(page.getByRole("region", { name: "12 V battery" })).toContainText("Synthetic mock");
  await checkWidths(page, testInfo, "disconnected");
});
