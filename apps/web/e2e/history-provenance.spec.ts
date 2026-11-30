import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { accountEmail, signIn } from "./helpers";

// Milestone 5c: previous-owner jobs, date ranges, approximate values, coverage and provenance.
// Every value is synthetic (see seedProvenanceFixtures in seed.ts).

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(dimensions.scrollWidth, `${label} overflowed`).toBeLessThanOrEqual(dimensions.clientWidth);
}

/** Checks the project width and a 320 px phone, optionally capturing review screenshots. */
async function checkWidths(page: Page, testInfo: TestInfo, fixture: string) {
  const capture = process.env.MBOARD_CAPTURE_REVIEW === "1";
  await expectNoHorizontalOverflow(page, `${testInfo.project.name} ${fixture}`);
  if (capture)
    await page.screenshot({
      animations: "disabled",
      fullPage: true,
      path: `test-results/review-m5c-${fixture}-${testInfo.project.name}.png`
    });
  const original = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 720 });
  await expectNoHorizontalOverflow(page, `320px ${fixture}`);
  if (capture && testInfo.project.name === "mobile")
    await page.screenshot({
      animations: "disabled",
      fullPage: true,
      path: `test-results/review-m5c-${fixture}-320.png`
    });
  if (original) await page.setViewportSize(original);
}

async function vehicleApi(page: Page): Promise<string> {
  const vehicles = (await (await page.request.get("/api/v1/vehicles")).json()) as {
    data: Array<{ id: string }>;
  };
  const id = vehicles.data[0]?.id;
  if (!id) throw new Error("The synthetic vehicle is missing.");
  return `/api/v1/vehicles/${id}`;
}

test("History keeps previous owners' jobs in a collapsed section and shows ranges, ≈ markers and coverage", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m5c-history", testInfo));
  await page.goto("/history");

  // The main timeline: owner-period entries only, with ranges, ≈ markers and coverage.
  const timeline = page.getByRole("list", { name: "History timeline" });
  const entries = timeline.getByTestId("history-entry");
  await expect(entries).toHaveCount(3);
  await expect(entries.nth(0)).toContainText("10 Feb 2026");
  // M5d: the meta line leads with the performer (workshop) when one is recorded.
  await expect(entries.nth(0)).toContainText("Synthetic Glass · 63,000 km · Covered by insurance");
  await expect(entries.nth(0)).not.toContainText("No cost recorded");
  await expect(entries.nth(1)).toContainText("Dec 2025");
  await expect(entries.nth(1)).toContainText("Synthetic Workshop · ≈61,500 km · ≈€1,040.00");
  await expect(entries.nth(2)).toContainText("Mar–May 2025");
  await expect(entries.nth(2)).toContainText("Expense · Wheels & Tires · €800.00");
  await expect(timeline).not.toContainText("Synthetic inspection");
  await expect(timeline).not.toContainText("Synthetic warranty repair");
  // Recorded costs count only owner expenses and say when an amount is approximate.
  await expect(page.getByTestId("history-costs")).toHaveText(
    "Recorded costs: ≈€1,840.00 across 2 entries · 1 approximate · all dates and categories"
  );

  // The collapsed previous-owner section, operated by keyboard.
  const section = page.getByTestId("previous-owners");
  const toggle = section.getByRole("button", { name: "Previous owners · 2 known jobs" });
  const rows = section.getByTestId("previous-owner-entry");
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(rows.first()).toBeHidden();
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toBeVisible();
  await expect(rows.nth(0)).toContainText("Jun 2020 · ≈32,000 km · Synthetic Dealer");
  await expect(rows.nth(0)).toContainText("Synthetic warranty repair");
  await expect(rows.nth(0)).toContainText("Covered by warranty");
  await expect(rows.nth(1)).toContainText("14 May 2019 · 21,000 km · Synthetic Dealer");
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(rows.first()).toBeHidden();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await checkWidths(page, testInfo, "history-previous-owners");

  // A row opens the normal event detail; previous-owner work carries no costs.
  await page.keyboard.press("Tab");
  await expect(rows.nth(0)).toBeFocused();
  await page.keyboard.press("Enter");
  const detail = page.getByTestId("history-detail");
  await expect(detail).toContainText("Service event · previous owner");
  await expect(detail.getByRole("heading", { name: "Jun 2020" })).toBeVisible();
  await expect(detail.getByTestId("event-coverage")).toHaveText("Covered by warranty");
  await expect(detail).toContainText("≈32,000 km (event only)");
  await expect(detail.getByTestId("record-source")).toHaveText("Source: BMW service report");
  await expect(detail).toContainText("Work done by a previous owner carries no costs in MBoard.");
  await expect(detail.getByRole("button", { name: "Add expense to this event" })).toHaveCount(0);
  if (testInfo.project.name === "desktop")
    // The list stays beside the detail, with the section open while one of its jobs is shown.
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  else await expect(section).toBeHidden();
  await checkWidths(page, testInfo, "history-previous-owner-detail");

  // An owner-period event shows its range, ≈ values and source line.
  await page.goto("/history");
  await entries.nth(1).click();
  await expect(detail.getByRole("heading", { name: "Dec 2025" })).toBeVisible();
  await expect(detail).toContainText("≈61,500 km (event only)");
  await expect(detail).toContainText("≈€1,040.00 · Maintenance");
  await expect(detail.getByTestId("record-source")).toHaveText(
    "Source: Invoice · Synthetic invoice 1001"
  );
  await expect(detail.getByRole("button", { name: "Add expense to this event" })).toBeVisible();
  await checkWidths(page, testInfo, "history-approximate-detail");

  // Filters never hide or count previous owners' jobs.
  await page.goto("/history?type=expenses");
  await expect(entries).toHaveCount(1);
  await expect(page.getByTestId("history-costs")).toHaveText(
    "Recorded costs: €800.00 across 1 entry · for the current filter"
  );
  await expect(
    section.getByRole("button", { name: "Previous owners · 2 known jobs" })
  ).toBeVisible();

  // Maintenance marks the approximate anchor; recent service lists the owner's own work only.
  await page.goto("/maintenance");
  const oil = page.getByTestId("schedule").filter({ hasText: "Engine oil and filter" });
  await expect(oil).toContainText("≈Dec 2025 at ≈61,500 km · service event");
  await expect(oil).toContainText("Next at ≈71,500 km · ≈7,500 km remaining");
  await expect(oil).toContainText("Next by ≈1 Dec 2026");
  await expect(
    page.getByRole("link", { name: /Synthetic inspection|Synthetic warranty/ })
  ).toHaveCount(0);
});

test("the new form fields create approximate, covered and previous-owner records", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m5c-forms", testInfo));
  const api = await vehicleApi(page);
  await page.goto("/history");

  // An approximate, warranty-covered visit with an approximate payment.
  await page.getByRole("button", { name: "Log maintenance", exact: true }).click();
  const log = page.getByRole("dialog", { name: "Log maintenance" });
  const more = log.getByRole("button", { name: /^More details/ });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(log.getByLabel("Approximate date")).toBeHidden();
  await log.getByLabel("Date", { exact: true }).fill("2026-03-01");
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await log.getByLabel("Approximate date").check();
  await expect(log.getByLabel("Earliest possible date")).toHaveValue("2026-03-01");
  await log.getByLabel("Latest possible date").fill("2026-03-31");
  await log.getByLabel("Approximate odometer").check();
  await log.getByLabel("Coverage").selectOption({ label: "Covered by warranty" });
  await log.getByLabel("Work item 1 description").fill("Synthetic approximate job");
  await log.getByLabel("Record the payment for this visit as one expense").check();
  await log.getByLabel("Amount (EUR)").fill("250");
  await log.getByLabel("Approximate amount").check();
  await checkWidths(page, testInfo, "form-more-details");
  await log.getByRole("button", { name: "Review" }).click();
  await expect(log).toContainText("Mar 2026");
  await expect(log).toContainText("≈64,000 km (stored on this event only)");
  await expect(log).toContainText("Covered by warranty");
  await expect(log).toContainText("≈€250.00 · Maintenance");
  await log.getByRole("button", { name: "Save maintenance" }).click();
  await expect(log).toBeHidden();

  let events = (
    (await (await page.request.get(`${api}/service-events`)).json()) as {
      data: Array<Record<string, unknown> & { expenses: unknown[] }>;
    }
  ).data;
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    ownershipScope: "owner",
    occurredOn: "2026-03-01",
    occurredOnLatest: "2026-03-31",
    odometerKm: 64_000,
    odometerPrecision: "approximate",
    coverage: "warranty",
    source: "app",
    sourceReference: null,
    expenses: [
      {
        amountCents: 25_000,
        amountPrecision: "approximate",
        occurredOn: "2026-03-01",
        occurredOnLatest: "2026-03-31",
        source: "app"
      }
    ]
  });

  // "Done by a previous owner" hides and blocks the cost section.
  await page.getByRole("button", { name: "Log maintenance", exact: true }).click();
  const earlier = page.getByRole("dialog", { name: "Log maintenance" });
  await earlier.getByLabel("Date", { exact: true }).fill("2018-07-01");
  await earlier.getByLabel("Odometer (km)").fill("");
  await earlier.getByRole("button", { name: /^More details/ }).click();
  await expect(
    earlier.getByLabel("Record the payment for this visit as one expense")
  ).toBeVisible();
  await earlier.getByLabel("Done by a previous owner").check();
  await expect(earlier.getByLabel("Record the payment for this visit as one expense")).toHaveCount(
    0
  );
  await expect(earlier.getByTestId("previous-owner-cost-note")).toHaveText(
    "Work done by a previous owner carries no costs, so no expense is recorded for it."
  );
  await earlier.getByLabel("Work item 1 description").fill("Synthetic earlier owner job");
  await earlier.getByRole("button", { name: "Review" }).click();
  await expect(earlier).toContainText("A previous owner (history only, no costs)");
  await expect(earlier).not.toContainText("Cost");
  await earlier.getByRole("button", { name: "Save maintenance" }).click();
  await expect(earlier).toBeHidden();
  events = (
    (await (await page.request.get(`${api}/service-events`)).json()) as {
      data: Array<Record<string, unknown> & { expenses: unknown[] }>;
    }
  ).data;
  expect(events.find((event) => event.ownershipScope === "previous_owner")).toMatchObject({
    occurredOn: "2018-07-01",
    expenses: []
  });
  // The server refuses a cost on previous-owner work even if a client sends one.
  const forged = await page.request.post(`${api}/service-events`, {
    headers: { origin: new URL(page.url()).origin },
    data: {
      ownershipScope: "previous_owner",
      occurredOn: "2018-07-02",
      odometerKm: null,
      performer: null,
      notes: null,
      workItems: [{ description: "Synthetic forged", scheduleId: null, performed: true }],
      idempotencyKey: crypto.randomUUID(),
      expense: { category: "maintenance", amountCents: 100, description: null }
    }
  });
  expect(forged.status()).toBe(400);

  // A standalone expense with an approximate amount; previous-owner jobs cannot be linked.
  await page.goto("/history");
  await expect(
    page
      .getByTestId("previous-owners")
      .getByRole("button", { name: "Previous owners · 1 known job" })
  ).toBeVisible();
  await page.getByTestId("page-actions").getByRole("button", { name: "Add expense" }).click();
  const expense = page.getByRole("dialog", { name: "Add expense" });
  await expect(expense.getByLabel("Linked service event").locator("option")).toHaveText([
    "Standalone expense",
    "Mar 2026 · Synthetic approximate job"
  ]);
  await expense.getByLabel("Payment date").fill("2026-02-01");
  await expense.getByLabel("Amount (EUR)").fill("100");
  await expense.getByRole("button", { name: /^More details/ }).click();
  await expense.getByLabel("Approximate amount").check();
  await expense.getByRole("button", { name: "Add expense" }).click();
  await expect(expense).toBeHidden();
  await expect(page.getByTestId("history-costs")).toHaveText(
    "Recorded costs: ≈€350.00 across 2 entries · 2 approximate · all dates and categories"
  );

  // Editing an event with a linked expense: details open, previous-owner locked with a reason.
  await page.getByTestId("history-entry").filter({ hasText: "Synthetic approximate job" }).click();
  await page.getByRole("button", { name: "Edit event" }).click();
  const edit = page.getByRole("dialog", { name: "Edit service event" });
  await expect(edit.getByRole("button", { name: /^More details/ })).toHaveAttribute(
    "aria-expanded",
    "true"
  );
  await expect(edit.getByLabel("Latest possible date")).toHaveValue("2026-03-31");
  await expect(edit.getByLabel("Coverage")).toHaveValue("warranty");
  const previousOwner = edit.getByLabel("Done by a previous owner");
  await expect(previousOwner).toBeDisabled();
  await expect(previousOwner).toHaveAccessibleDescription(
    "This event has linked expenses. Delete them first: a previous owner's work carries no costs."
  );
  await checkWidths(page, testInfo, "form-edit-locked");
});
