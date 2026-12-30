import { expect, test, type Page, type TestInfo } from "./fixtures";

import {
  accountEmail,
  expectPageActionRow,
  expectSecondaryGrid,
  LONG_FLOW_TIMEOUT,
  openPage,
  reloadPage,
  reviewScreenshot,
  signIn
} from "./helpers";

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(dimensions.scrollWidth, `${label} overflowed`).toBeLessThanOrEqual(dimensions.clientWidth);
}

/** Checks the project width and a 320 px phone, with opt-in review screenshots. */
async function checkWidths(page: Page, testInfo: TestInfo, fixture: string, heading: string) {
  await expectNoHorizontalOverflow(page, `${testInfo.project.name} ${fixture}`);
  await reviewScreenshot(page, `m5a-${fixture}-${testInfo.project.name}`);
  const original = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 720 });
  await reloadPage(page);
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  await expectNoHorizontalOverflow(page, `320px ${fixture}`);
  if (testInfo.project.name === "mobile") await reviewScreenshot(page, `m5a-${fixture}-320`);
  if (original) await page.setViewportSize(original);
  await reloadPage(page);
}

/**
 * Returns the visible History filter form. Below the desktop breakpoint it is collapsed behind a
 * "Filters (n)" disclosure button, which is opened (and checked) first; on desktop the filter row
 * is always visible and the button is not shown.
 */
async function openHistoryFilters(page: Page, testInfo: TestInfo, label: string) {
  const form = page.getByRole("form", { name: "History filters" });
  const toggle = page.getByRole("button", { name: label, exact: true });
  if (testInfo.project.name === "desktop") {
    await expect(page.getByRole("button", { name: /^Filters/ })).toBeHidden();
  } else {
    await expect(form).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  }
  await expect(form).toBeVisible();
  return form;
}

function quickActionsTrigger(page: Page, testInfo: TestInfo) {
  return testInfo.project.name === "mobile"
    ? page.getByRole("button", { name: "Open quick actions" })
    : page.getByRole("button", { name: "Quick actions", exact: true });
}

test("creates a schedule with a baseline, logs maintenance and shows it in History and Overview", async ({
  page
}, testInfo) => {
  // A genuinely long flow: two schedules and a logged event (three saves, each re-rendering the
  // page) plus nine full page loads of Maintenance, History and Overview, six of them the 320 px
  // width checks' reloads. It took 17–22 s with a single worker on a warm `next dev` server and
  // 17–31 s across five runs with two, beyond the global 30 s budget.
  test.setTimeout(LONG_FLOW_TIMEOUT);
  await signIn(page, accountEmail("m5-maintenance", testInfo));
  await openPage(page, "/maintenance");
  await expect(page.getByTestId("maintenance-empty")).toContainText("No maintenance schedules yet");
  // M12c: one short muted line, "Based on 64,000 km · Manual, <age or date>".
  await expect(page.getByTestId("maintenance-odometer")).toHaveText(
    /^Based on 64,000 km · Manual, (just now|\d+ (min|h|d) ago|\d{1,2} \w{3} \d{4})$/
  );
  await expectPageActionRow(page, testInfo, ["Log maintenance", "Add schedule"]);
  await checkWidths(page, testInfo, "maintenance-empty", "Maintenance");

  await page.getByRole("button", { name: "Create the first schedule" }).click();
  const create = page.getByRole("dialog", { name: "Add maintenance schedule" });
  await create.getByLabel("Maintenance type").selectOption({ label: "Engine oil and filter" });
  await create.getByLabel("Every (km)").fill("10000");
  await create.getByLabel("Every (months)").fill("12");
  await create.getByLabel("Last done at (km)").fill("55000");
  await create.getByRole("button", { name: "Create schedule" }).click();
  await expect(create).toBeHidden();

  const oil = page.getByTestId("schedule").filter({ hasText: "Engine oil and filter" });
  await expect(oil.getByTestId("due-status")).toContainText("Approaching");
  // The baseline has km but no date, so the months dimension is unknown: partial.
  await expect(oil.getByTestId("due-status")).toContainText("partial");
  await expect(oil).toContainText("Next at 65,000 km · 1,000 km remaining");
  await expect(oil).toContainText("Time: no baseline date");
  await expect(oil).toContainText("55,000 km · user-entered baseline");
  await expect(oil.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "90");
  await expect(oil).toContainText("90 % of interval used");

  await page.getByRole("button", { name: "Add schedule" }).click();
  const second = page.getByRole("dialog", { name: "Add maintenance schedule" });
  await second.getByLabel("Maintenance type").selectOption({ label: "Cabin filter" });
  await second.getByLabel("Every (months)").fill("24");
  await second.getByLabel("Last done on").fill("2025-06-01");
  await second.getByRole("button", { name: "Create schedule" }).click();
  await expect(second).toBeHidden();
  await expect(page.getByTestId("schedule")).toHaveCount(2);

  await page.getByRole("button", { name: "Log maintenance", exact: true }).click();
  const log = page.getByRole("dialog", { name: "Log maintenance" });
  await expect(log.getByLabel("Odometer (km)")).toHaveValue("64000");
  await expect(log).toContainText("Prefilled from the latest reading: 64,000 km · Manual");
  await log.getByLabel("Work item 1 schedule").selectOption({ label: "Engine oil and filter" });
  await expect(log.getByLabel("Work item 1 description")).toHaveValue("Engine oil and filter");
  await log.getByRole("button", { name: "Add work item" }).click();
  await log.getByLabel("Work item 2 description").fill("Synthetic wiper blades");
  await log.getByLabel("Workshop or performer").fill("Synthetic Service");
  await log.getByLabel("Record the payment for this visit as one expense").check();
  await log.getByLabel("Amount (EUR)").fill("189.90");
  await log.getByRole("button", { name: "Review" }).click();
  const summary = log.getByTestId("reset-summary");
  await expect(summary).toContainText("These schedules will be reset:");
  await expect(summary).toContainText("Engine oil and filter");
  await expect(summary).not.toContainText("Cabin filter");
  await expect(log).toContainText("€189.90 · Maintenance");
  await log.getByRole("button", { name: "Save maintenance" }).click();
  await expect(log).toBeHidden();

  await expect(oil.getByTestId("due-status")).toHaveText("OK");
  await expect(oil).toContainText("Next at 74,000 km · 10,000 km remaining");
  await expect(oil).toContainText("64,000 km · service event");
  await expect(page.getByRole("link", { name: /Engine oil and filter \+1/ })).toBeVisible();

  await openPage(page, "/history");
  const entry = page.getByTestId("history-entry").first();
  await expect(entry).toContainText("Engine oil and filter +1 more");
  await expect(page.getByTestId("history-costs")).toHaveText(
    "Recorded costs: €189.90 across 1 entry · all dates and categories"
  );
  await expect(page.getByTestId("history-costs")).not.toContainText("everything recorded");
  await expect(page.getByRole("main")).not.toContainText(/ownership cost|cost of ownership/i);
  await entry.click();
  const detail = page.getByTestId("history-detail");
  await expect(detail).toContainText("Synthetic wiper blades");
  await expect(detail).toContainText("Synthetic Service");
  await expect(detail).toContainText("64,000 km (event only)");
  await expect(detail).toContainText("€189.90 · Maintenance");
  await checkWidths(page, testInfo, "history-detail", "History");

  await openPage(page, "/");
  const maintenance = page.getByTestId("overview-maintenance");
  await expect(maintenance).toContainText("Next service");
  await expect(maintenance).toContainText(/Engine oil and filter|Cabin filter/);
  await expect(page.getByTestId("overview-history")).toContainText("Engine oil and filter +1");
  await expect(page.getByTestId("overview-action-items")).toHaveCount(0);
  await expectSecondaryGrid(page, testInfo, ["overview-maintenance", "overview-history"]);
  await checkWidths(page, testInfo, "overview-maintenance", "Overview");
});

test("edits and deletes an event with confirmation, records an unknown expense and filters History", async ({
  page
}, testInfo) => {
  // A genuinely long flow: an edit, a delete, a new expense and three filter applications, each
  // re-rendering History on the server, plus the 320 px reloads (about thirteen History renders
  // in all). It took about 18 s with a single worker on a warm `next dev` server and 12–35 s
  // across five runs with two, beyond the global 30 s budget.
  test.setTimeout(LONG_FLOW_TIMEOUT);
  await signIn(page, accountEmail("m5-history", testInfo));
  await openPage(page, "/");
  await expect(page.getByTestId("overview-maintenance")).toContainText("Brake fluid");
  await openPage(page, "/history");
  await page
    .getByTestId("history-entry")
    .filter({ hasText: "Synthetic brake fluid flush" })
    .click();
  const detail = page.getByTestId("history-detail");
  await expect(detail).toContainText("€95.00 · Maintenance");
  // Below the lg breakpoint (phone and 768 px tablet) the detail replaces the list.
  if (testInfo.project.name !== "desktop") {
    await expect(page.getByRole("list", { name: "History timeline" })).toBeHidden();
    await expect(page.getByRole("link", { name: "Back to history" })).toBeVisible();
  } else await expect(page.getByRole("list", { name: "History timeline" })).toBeVisible();

  await detail.getByRole("button", { name: "Edit event" }).click();
  const edit = page.getByRole("dialog", { name: "Edit service event" });
  await edit.getByLabel("Workshop or performer").fill("Synthetic Garage Two");
  await edit.getByLabel("Odometer (km)").fill("63150");
  await edit.getByRole("button", { name: "Review" }).click();
  await expect(edit.getByTestId("reset-summary")).toContainText("Brake fluid");
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(edit).toBeHidden();
  await expect(detail).toContainText("Synthetic Garage Two");
  await expect(detail).toContainText("63,150 km (event only)");

  await detail.getByRole("button", { name: "Delete event" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Delete this service event?" });
  await expect(confirm).toContainText("Its linked expense (€95.00) will be deleted too.");
  await expect(confirm).toContainText("Action items resolved by this event are kept and unlinked.");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "Delete event" }).click();
  await confirm.getByRole("button", { name: "Delete event and expenses" }).click();
  await expect(page.getByTestId("history-empty")).toContainText("No service events or expenses");

  await page.getByRole("button", { name: "Add expense", exact: true }).click();
  const add = page.getByRole("dialog", { name: "Add expense" });
  await add.getByLabel("Category").selectOption("insurance");
  await add.getByLabel("Vendor or description").fill("Synthetic insurer");
  await add.getByRole("button", { name: "Add expense" }).click();
  await expect(add).toBeHidden();
  const costs = page.getByTestId("history-costs");
  // No entry in view has a known amount: no "€0.00" sum, only the unknown count.
  await expect(costs).toHaveText(
    "No recorded amounts · 1 entry with unknown amount · all dates and categories"
  );
  await expect(costs).not.toContainText("€");
  await expect(page.getByTestId("history-entry").first()).toContainText("Amount unknown");

  let filters = await openHistoryFilters(page, testInfo, "Filters");
  await filters.getByLabel("Type").selectOption("events");
  await filters.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/type=events/);
  await expect(page.getByTestId("history-empty")).toContainText("No entries match these filters.");
  filters = await openHistoryFilters(page, testInfo, "Filters (1)");
  await filters.getByLabel("Type").selectOption("all");
  await filters.getByLabel("Category").selectOption("repairs");
  await filters.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/category=repairs/);
  await expect(page.getByTestId("history-empty")).toBeVisible();
  filters = await openHistoryFilters(page, testInfo, "Filters (1)");
  await filters.getByLabel("Category").selectOption("insurance");
  await filters.getByLabel("From").fill("2000-01-01");
  await filters.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/category=insurance/);
  await expect(page.getByTestId("history-entry")).toHaveCount(1);
  await expect(page.getByTestId("history-costs")).toContainText("for the current filter");
  if (testInfo.project.name !== "desktop")
    await expect(page.getByRole("button", { name: "Filters (2)" })).toBeVisible();

  await page.getByTestId("history-entry").first().click();
  await expect(page.getByTestId("history-detail")).toContainText("Synthetic insurer");
  await expect(page.getByTestId("history-detail")).toContainText("Insurance");
  if (testInfo.project.name !== "desktop") {
    await expect(page.getByRole("form", { name: "History filters" })).toBeHidden();
    await expect(page.getByRole("button", { name: /^Filters/ })).toBeHidden();
    await page.getByRole("link", { name: "Back to history" }).click();
    await expect(page.getByRole("list", { name: "History timeline" })).toBeVisible();
    await expect(page).toHaveURL(/category=insurance/);
  }
  await checkWidths(page, testInfo, "history-filtered", "History");
});

test("History filters collapse behind a keyboard-operable Filters toggle below the desktop breakpoint", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m5-history", testInfo));
  // Two active filters taken from the URL; the data shown does not matter here.
  await openPage(page, "/history?type=expenses&category=insurance");
  const form = page.getByRole("form", { name: "History filters" });
  await expectPageActionRow(page, testInfo, ["Log maintenance", "Add expense"]);
  // M12c follow-up: History's "Add expense" has the Plus icon of the Expenses page's button.
  await expect(
    page
      .getByTestId("page-actions")
      .getByRole("button", { name: "Add expense", exact: true })
      .locator("svg")
  ).toHaveCount(1);
  if (testInfo.project.name === "desktop") {
    // The desktop filter row is unchanged: no toggle, every field and Apply on one row.
    await expect(page.getByRole("button", { name: /^Filters/ })).toBeHidden();
    await expect(form).toBeVisible();
    const tops = new Set<number>();
    for (const label of ["Type", "Category", "From", "To"])
      tops.add(Math.round((await form.getByLabel(label).boundingBox())?.y ?? -1));
    expect(tops.size).toBe(1);
    await expect(form.getByLabel("Type")).toHaveValue("expenses");
    await expect(form.getByLabel("Category")).toHaveValue("insurance");
    await checkWidths(page, testInfo, "history-filters", "History");
    return;
  }

  const toggle = page.getByRole("button", { name: "Filters (2)", exact: true });
  await expect(toggle).toBeVisible();
  // The toggle sits below the two action buttons and spans the full width of the action row.
  const actionsBox = await page.getByTestId("page-actions").boundingBox();
  const toggleBox = await toggle.boundingBox();
  expect((toggleBox?.y ?? 0) >= (actionsBox?.y ?? 0) + (actionsBox?.height ?? 0)).toBe(true);
  expect(Math.abs((toggleBox?.x ?? -10) - (actionsBox?.x ?? 0))).toBeLessThanOrEqual(1);
  expect(Math.abs((toggleBox?.width ?? 0) - (actionsBox?.width ?? -10))).toBeLessThanOrEqual(1);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  // aria-controls names the collapsed form (role locators skip hidden elements, so use the id).
  const controls = await toggle.getAttribute("aria-controls");
  expect(controls).toBeTruthy();
  const controlled = page.locator(`[id="${controls}"]`);
  await expect(controlled).toHaveCount(1);
  await expect(controlled).toHaveAttribute("aria-label", "History filters");
  await expect(form).toBeHidden();

  // Enter opens the existing fields and moves focus to the first one.
  await expect(toggle).toBeEnabled();
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(form).toBeVisible();
  await expect(form.getByLabel("Type")).toBeFocused();
  await expect(form.getByLabel("Type")).toHaveValue("expenses");
  await expect(form.getByLabel("Category")).toHaveValue("insurance");
  await reviewScreenshot(page, `m5a-history-filters-open-${testInfo.project.name}`);

  // Escape collapses the form and returns focus to the toggle.
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();

  // Space reopens it; the filters are then changed and applied with the keyboard only.
  await page.keyboard.press(" ");
  await expect(form).toBeVisible();
  await expect(form.getByLabel("Type")).toBeFocused();
  await form.getByLabel("Category").selectOption("");
  await form.getByRole("button", { name: "Apply" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/type=expenses/);
  await expect(page).not.toHaveURL(/category=insurance/);
  const updated = page.getByRole("button", { name: "Filters (1)", exact: true });
  await expect(updated).toHaveAttribute("aria-expanded", "false");
  await expect(form).toBeHidden();

  // A pointer click toggles it as well.
  await updated.click();
  await expect(form).toBeVisible();
  await updated.click();
  await expect(form).toBeHidden();
  await checkWidths(page, testInfo, "history-filters", "History");
});

test("creates, filters and closes action items with a resolving event", async ({
  page
}, testInfo) => {
  // A genuinely long flow: three saves (two items and the close), each re-rendering Maintenance,
  // plus six full page loads (Maintenance, Overview and the four 320 px width-check reloads).
  // It took 10–26 s across five runs with two workers, too close to the global 30 s budget.
  test.setTimeout(LONG_FLOW_TIMEOUT);
  await signIn(page, accountEmail("m5-actions", testInfo));
  await openPage(page, "/maintenance");
  const panel = page.locator("#action-items");
  const items = panel.getByTestId("action-item");
  await expect(panel).toContainText("No action items yet.");

  for (const item of [
    { title: "Synthetic brake squeal", kind: "issue", priority: "high", estimate: "120" },
    { title: "Synthetic wax", kind: "task", priority: "low", estimate: "" }
  ]) {
    await panel.getByRole("button", { name: "Add action item" }).click();
    const dialog = page.getByRole("dialog", { name: "Add action item" });
    await dialog.getByLabel("Title").fill(item.title);
    await dialog.getByLabel("Type").selectOption(item.kind);
    await dialog.getByLabel("Priority").selectOption(item.priority);
    if (item.estimate) await dialog.getByLabel("Estimated cost (EUR)").fill(item.estimate);
    await dialog.getByRole("button", { name: "Add action item" }).click();
    await expect(dialog).toBeHidden();
  }
  await expect(items).toHaveCount(2);
  // M5d: issues and tasks are separate lists (columns from 1024 px, a switch below); the
  // former Type filter is gone. Each item is a compact row that expands in place.
  await expect(panel.getByLabel("Type")).toHaveCount(0);
  const issues = panel.getByTestId("action-column-issue").getByTestId("action-item");
  await expect(issues).toHaveCount(1);
  await expect(issues.first()).toContainText("Synthetic brake squeal");
  await expect(issues.first().getByTestId("priority-badge")).toHaveText("Priority: High");
  await expect(panel.getByTestId("action-column-task").getByTestId("action-item")).toHaveCount(1);
  await issues.first().getByTestId("action-item-toggle").click();
  await expect(issues.first()).toContainText("Estimated €120.00 (not an expense)");

  await issues.first().getByRole("button", { name: "Close" }).click();
  const close = page.getByRole("dialog", { name: "Edit action item" });
  await expect(close.getByLabel("Status")).toHaveValue("completed");
  await close
    .getByLabel("Resolved by service event")
    .selectOption({ label: "14 Feb 2026 · Synthetic brake fluid flush" });
  await close.getByRole("button", { name: "Save action item" }).click();
  await expect(close).toBeHidden();
  await expect(panel.getByTestId("action-column-issue")).toContainText(
    "No issues match this status."
  );
  await panel.getByLabel("Status").selectOption("completed");
  await expect(items).toHaveCount(1);
  const completed = items.first().getByTestId("action-item-toggle");
  await expect(completed).toContainText("Completed");
  // The row stays expanded across the refresh after closing it; expand it otherwise.
  if ((await completed.getAttribute("aria-expanded")) !== "true") await completed.click();
  await expect(items.first().getByTestId("action-item-details")).toBeVisible();
  await expect(items.first().getByTestId("action-item-details")).toContainText(
    "Resolved by 14 Feb 2026 · Synthetic brake fluid flush"
  );
  await expect(page.getByTestId("history-costs")).toHaveCount(0);
  await checkWidths(page, testInfo, "action-items", "Maintenance");

  await openPage(page, "/");
  const open = page.getByTestId("overview-action-items");
  await expect(open).toContainText("Synthetic wax");
  await expect(open).not.toContainText("Synthetic brake squeal");
  // One secondary grid in the approved order; a manual vehicle has no battery card.
  await expectSecondaryGrid(page, testInfo, [
    "overview-maintenance",
    "overview-action-items",
    "overview-history"
  ]);
  await checkWidths(page, testInfo, "overview-secondary", "Overview");
});

test("quick actions enable the record forms and every other action", async ({ page }, testInfo) => {
  await signIn(page, accountEmail("m5-actions", testInfo));
  const trigger = quickActionsTrigger(page, testInfo);
  await trigger.click();
  const menu = page.getByRole("dialog", { name: "Quick actions" });
  for (const name of [
    /Record odometer/,
    /Log maintenance/,
    /Add expense/,
    /Add action item/,
    /Tire switch/,
    /Add refuel/,
    /Add photo/
  ])
    await expect(menu.getByRole("button", { name })).toBeEnabled();
  // M10b enabled Add photo (it opens the Gallery's upload dialog); no action waits any more.
  await expect(menu.getByText(/Available in Milestone/)).toHaveCount(0);

  await menu.getByRole("button", { name: /Add action item/ }).click();
  const add = page.getByRole("dialog", { name: "Add action item" });
  await add.getByLabel("Title").fill("Synthetic quick task");
  await add.getByRole("button", { name: "Add action item" }).click();
  await expect(add).toBeHidden();
  await expect(page.getByTestId("overview-action-items")).toContainText("Synthetic quick task");

  await trigger.click();
  await page
    .getByRole("dialog", { name: "Quick actions" })
    .getByRole("button", { name: /Log maintenance/ })
    .click();
  const log = page.getByRole("dialog", { name: "Log maintenance" });
  await expect(log.getByLabel("Odometer (km)")).toHaveValue("64000");
  await expect(log.getByLabel("Work item 1 schedule")).toContainText("Brake fluid");
  await page.keyboard.press("Escape");
  await expect(log).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.click();
  await page
    .getByRole("dialog", { name: "Quick actions" })
    .getByRole("button", { name: /Add expense/ })
    .click();
  const expense = page.getByRole("dialog", { name: "Add expense" });
  await expect(expense.getByLabel("Linked service event")).toContainText(
    "14 Feb 2026 · Synthetic brake fluid flush"
  );
  await page.keyboard.press("Escape");
  await expect(expense).toBeHidden();
});

test("confirms an unverified VIN correction and shows a BMW-verified VIN read-only", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m5-vin", testInfo));
  await openPage(page, "/settings/garage");
  const unverified = page
    .getByRole("heading", { name: "Synthetic M5 car", exact: true })
    .locator("xpath=ancestor::section[1]");
  await unverified.getByText("Edit vehicle information").click();
  // An unverified VIN stays editable and keeps the confirmation flow.
  await expect(unverified.getByLabel("Private VIN")).toBeEditable();
  await expect(unverified.getByTestId("vin-locked")).toHaveCount(0);
  await expect(unverified).not.toContainText("Verified by BMW");
  await unverified.getByLabel("Private VIN").fill("WBAE2EUNV00000002");
  await unverified.getByRole("button", { name: "Save vehicle" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Correct the VIN of this car?" });
  await expect(confirm).toContainText(
    "Only correct the VIN when it was entered wrongly for this same car."
  );
  await expect(confirm).toContainText("To track a different car, add it as a new vehicle instead");
  await confirm.getByRole("button", { name: "Correct VIN for the same car" }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText("Saved successfully.")).toBeVisible();

  const locked = page
    .getByRole("heading", { name: "Synthetic verified car", exact: true })
    .locator("xpath=ancestor::section[1]");
  await locked.getByText("Edit vehicle information").click();
  // A VIN verified by a (disabled) personal BMW link is shown read-only with its note.
  const lockedVin = locked.getByLabel("Private VIN");
  const lockedNote = "Verified by BMW — to track a different car, add it as a new vehicle.";
  await expect(lockedVin).toHaveValue("WBAE2EVRF00000001");
  await expect(lockedVin).toHaveAttribute("readonly", "");
  await expect(lockedVin).not.toBeEditable();
  await expect(lockedVin).toHaveAccessibleDescription(lockedNote);
  await expect(locked.getByText(lockedNote)).toBeVisible();
  await lockedVin.focus();
  await page.keyboard.type("X");
  await expect(lockedVin).toHaveValue("WBAE2EVRF00000001");
  // Other identity fields still save; the unchanged VIN needs no confirmation.
  await locked.getByLabel("Engine").fill("S58");
  await locked.getByRole("button", { name: "Save vehicle" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByRole("alert").filter({ hasText: /verified by BMW/ })).toHaveCount(0);
  await expect
    .poll(async () => {
      const list = (await (await page.request.get("/api/v1/vehicles")).json()) as {
        data: Array<{ model: string; engine: string | null }>;
      };
      return list.data.find((vehicle) => vehicle.model === "Synthetic verified car")?.engine;
    })
    .toBe("S58");

  // The server enforces the same policy without the UI.
  const origin = new URL(page.url()).origin;
  const vehicles = (await (await page.request.get("/api/v1/vehicles")).json()) as {
    data: Array<{ id: string; model: string; vin: string | null; updatedAt: string }>;
  };
  const target = vehicles.data.find((vehicle) => vehicle.model === "Synthetic M5 car");
  const verified = vehicles.data.find((vehicle) => vehicle.model === "Synthetic verified car");
  expect(target?.vin).toBe("WBAE2EUNV00000002");
  expect(verified?.vin).toBe("WBAE2EVRF00000001");
  const body = (vin: string, model: string) => ({
    registrationNumber: null,
    vin,
    model,
    chassis: "F87",
    modelYear: 2020,
    engine: null,
    fuelType: null,
    preferredFuelGrade: null,
    fuelTankLiters: null,
    acquiredOn: null,
    acquisitionKm: null,
    acquisitionPriceEurCents: null
  });
  const unconfirmed = await page.request.patch(`/api/v1/vehicles/${target?.id}`, {
    data: { ...body("WBAE2EUNV00000003", "Synthetic M5 car"), updatedAt: target?.updatedAt },
    headers: { origin }
  });
  expect(unconfirmed.status()).toBe(409);
  expect(((await unconfirmed.json()) as { error: { code: string } }).error.code).toBe(
    "vin_correction_confirmation_required"
  );
  const lockedPatch = await page.request.patch(`/api/v1/vehicles/${verified?.id}`, {
    data: {
      ...body("WBAE2EVRF00000003", "Synthetic verified car"),
      updatedAt: verified?.updatedAt,
      confirmVinCorrection: true
    },
    headers: { origin }
  });
  expect(lockedPatch.status()).toBe(409);
  expect(((await lockedPatch.json()) as { error: { code: string } }).error.code).toBe("vin_locked");
  await checkWidths(page, testInfo, "settings-vin", "My Garage");
});

test("denies forged cross-tenant maintenance and history identifiers", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m5-victim", testInfo));
  const victimVehicle = (
    (await (await page.request.get("/api/v1/vehicles")).json()) as { data: Array<{ id: string }> }
  ).data[0]?.id;
  expect(victimVehicle).toBeTruthy();
  const base = `/api/v1/vehicles/${victimVehicle}`;
  const events = (
    (await (await page.request.get(`${base}/service-events`)).json()) as {
      data: Array<{ id: string; expenses: Array<{ id: string }> }>;
    }
  ).data;
  const eventId = events[0]?.id;
  const expenseId = events[0]?.expenses[0]?.id;
  const view = (
    (await (await page.request.get(`${base}/maintenance-schedules`)).json()) as {
      data: { active: Array<{ schedule: { id: string } }> };
    }
  ).data;
  const scheduleId = view.active[0]?.schedule.id;
  const itemId = (
    (await (await page.request.get(`${base}/action-items`)).json()) as {
      data: Array<{ id: string }>;
    }
  ).data[0]?.id;
  for (const id of [eventId, expenseId, scheduleId, itemId]) expect(id).toBeTruthy();

  await page.context().clearCookies();
  await signIn(page, accountEmail("m5-attacker", testInfo));
  const origin = new URL(page.url()).origin;
  const ownVehicle = (
    (await (await page.request.get("/api/v1/vehicles")).json()) as { data: Array<{ id: string }> }
  ).data[0]?.id;
  const own = `/api/v1/vehicles/${ownVehicle}`;

  // Reads through the victim's vehicle reveal nothing.
  expect((await page.request.get(`${base}/maintenance-schedules`)).status()).toBe(404);
  expect(await (await page.request.get(`${base}/service-events`)).json()).toEqual({ data: [] });
  expect(await (await page.request.get(`${base}/expenses`)).json()).toEqual({ data: [] });
  expect(await (await page.request.get(`${base}/action-items`)).json()).toEqual({ data: [] });
  expect((await page.request.get(`${base}/service-events/${eventId}`)).status()).toBe(404);
  // Children reached by guessed IDs through the attacker's own vehicle.
  expect((await page.request.get(`${own}/service-events/${eventId}`)).status()).toBe(404);

  const event = {
    occurredOn: "2026-01-01",
    odometerKm: null,
    performer: null,
    notes: null,
    workItems: [{ description: "Forged", scheduleId: null, performed: true }],
    idempotencyKey: "00000000-0000-4000-8000-00000000e2e0",
    expense: null
  };
  const forged: Array<[string, Promise<{ status(): number }>, number]> = [
    [
      "create event on victim vehicle",
      page.request.post(`${base}/service-events`, { data: event, headers: { origin } }),
      404
    ],
    [
      "edit victim schedule",
      page.request.patch(`${base}/maintenance-schedules/${scheduleId}`, {
        data: {
          intervalKm: 1,
          intervalMonths: null,
          notes: null,
          active: true,
          baselineOn: null,
          baselineKm: null,
          updatedAt: "2026-01-01T00:00:00Z"
        },
        headers: { origin }
      }),
      404
    ],
    [
      "delete victim event",
      page.request.delete(`${base}/service-events/${eventId}?confirmLinkedExpenseDeletion=true`, {
        headers: { origin }
      }),
      404
    ],
    [
      "delete victim event via own vehicle",
      page.request.delete(`${own}/service-events/${eventId}?confirmLinkedExpenseDeletion=true`, {
        headers: { origin }
      }),
      404
    ],
    [
      "delete victim expense via own vehicle",
      page.request.delete(`${own}/expenses/${expenseId}`, { headers: { origin } }),
      404
    ],
    [
      "edit victim action item via own vehicle",
      page.request.patch(`${own}/action-items/${itemId}`, {
        data: {
          kind: "task",
          title: "Forged",
          status: "open",
          priority: "low",
          deadlineOn: null,
          estimatedCostCents: null,
          notes: null,
          resolvedByEventId: null,
          updatedAt: "2026-01-01T00:00:00Z"
        },
        headers: { origin }
      }),
      404
    ],
    [
      "link victim schedule from own vehicle",
      page.request.post(`${own}/service-events`, {
        data: {
          ...event,
          idempotencyKey: "00000000-0000-4000-8000-00000000e2e1",
          workItems: [{ description: "Forged", scheduleId, performed: true }]
        },
        headers: { origin }
      }),
      400
    ],
    [
      "link victim event to own expense",
      page.request.post(`${own}/expenses`, {
        data: {
          occurredOn: "2026-01-01",
          category: "other",
          amountCents: 1,
          description: null,
          eventId,
          idempotencyKey: "00000000-0000-4000-8000-00000000e2e2"
        },
        headers: { origin }
      }),
      400
    ],
    ["mutation without Origin", page.request.delete(`${own}/expenses/${expenseId}`), 403]
  ];
  for (const [label, response, status] of forged)
    expect((await response).status(), label).toBe(status);

  // The victim's records are intact.
  await page.context().clearCookies();
  await signIn(page, accountEmail("m5-victim", testInfo));
  const after = (
    (await (await page.request.get(`${base}/service-events`)).json()) as {
      data: Array<{ id: string; expenses: unknown[] }>;
    }
  ).data;
  expect(after.map((row) => row.id)).toEqual([eventId]);
  expect(after[0]?.expenses).toHaveLength(1);
});
