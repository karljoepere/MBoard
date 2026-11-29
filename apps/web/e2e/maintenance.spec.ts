import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { accountEmail, signIn } from "./helpers";

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(dimensions.scrollWidth, `${label} overflowed`).toBeLessThanOrEqual(dimensions.clientWidth);
}

/** Checks the project width and a 320 px phone, optionally capturing review screenshots. */
async function checkWidths(page: Page, testInfo: TestInfo, fixture: string, heading: string) {
  const capture = process.env.MBOARD_CAPTURE_REVIEW === "1";
  await expectNoHorizontalOverflow(page, `${testInfo.project.name} ${fixture}`);
  if (capture)
    await page.screenshot({
      animations: "disabled",
      fullPage: true,
      path: `test-results/review-m5a-${fixture}-${testInfo.project.name}.png`
    });
  const original = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 720 });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  await expectNoHorizontalOverflow(page, `320px ${fixture}`);
  if (capture && testInfo.project.name === "mobile")
    await page.screenshot({
      animations: "disabled",
      fullPage: true,
      path: `test-results/review-m5a-${fixture}-320.png`
    });
  if (original) await page.setViewportSize(original);
  await page.reload();
}

function quickActionsTrigger(page: Page, testInfo: TestInfo) {
  return testInfo.project.name === "mobile"
    ? page.getByRole("button", { name: "Open quick actions" })
    : page.getByRole("button", { name: "Quick actions", exact: true });
}

test("creates a schedule with a baseline, logs maintenance and shows it in History and Overview", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m5-maintenance", testInfo));
  await page.goto("/maintenance");
  await expect(page.getByTestId("maintenance-empty")).toContainText("No maintenance schedules yet");
  await expect(page.getByTestId("maintenance-odometer")).toContainText("64,000 km · Manual");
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

  await page.goto("/history");
  const entry = page.getByTestId("history-entry").first();
  await expect(entry).toContainText("Engine oil and filter +1 more");
  await expect(page.getByTestId("history-costs")).toContainText(
    "Recorded costs: €189.90 across 1 entry"
  );
  await expect(page.getByRole("main")).not.toContainText(/ownership cost|cost of ownership/i);
  await entry.click();
  const detail = page.getByTestId("history-detail");
  await expect(detail).toContainText("Synthetic wiper blades");
  await expect(detail).toContainText("Synthetic Service");
  await expect(detail).toContainText("64,000 km (event only)");
  await expect(detail).toContainText("€189.90 · Maintenance");
  await checkWidths(page, testInfo, "history-detail", "History");

  await page.goto("/");
  const maintenance = page.getByTestId("overview-maintenance");
  await expect(maintenance).toContainText("Next service");
  await expect(maintenance).toContainText(/Engine oil and filter|Cabin filter/);
  await expect(page.getByTestId("overview-history")).toContainText("Engine oil and filter +1");
  await expect(page.getByTestId("overview-action-items")).toHaveCount(0);
  await checkWidths(page, testInfo, "overview-maintenance", "Overview");
});

test("edits and deletes an event with confirmation, records an unknown expense and filters History", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m5-history", testInfo));
  await page.goto("/");
  await expect(page.getByTestId("overview-maintenance")).toContainText("Brake fluid");
  await page.goto("/history");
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
  await expect(costs).toContainText(
    "Recorded costs: €0.00 across 0 entries · 1 entry with unknown amount"
  );
  await expect(page.getByTestId("history-entry").first()).toContainText("Amount unknown");

  const filters = page.getByRole("form", { name: "History filters" });
  await filters.getByLabel("Type").selectOption("events");
  await filters.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("history-empty")).toContainText("No entries match these filters.");
  await page.getByRole("form", { name: "History filters" }).getByLabel("Type").selectOption("all");
  await page
    .getByRole("form", { name: "History filters" })
    .getByLabel("Category")
    .selectOption("repairs");
  await page
    .getByRole("form", { name: "History filters" })
    .getByRole("button", { name: "Apply" })
    .click();
  await expect(page.getByTestId("history-empty")).toBeVisible();
  await page
    .getByRole("form", { name: "History filters" })
    .getByLabel("Category")
    .selectOption("insurance");
  await page.getByRole("form", { name: "History filters" }).getByLabel("From").fill("2000-01-01");
  await page
    .getByRole("form", { name: "History filters" })
    .getByRole("button", { name: "Apply" })
    .click();
  await expect(page.getByTestId("history-entry")).toHaveCount(1);
  await expect(page.getByTestId("history-costs")).toContainText("for the current filter");

  await page.getByTestId("history-entry").first().click();
  await expect(page.getByTestId("history-detail")).toContainText("Synthetic insurer");
  await expect(page.getByTestId("history-detail")).toContainText("Insurance");
  if (testInfo.project.name !== "desktop") {
    await expect(page.getByRole("form", { name: "History filters" })).toBeHidden();
    await page.getByRole("link", { name: "Back to history" }).click();
    await expect(page.getByRole("list", { name: "History timeline" })).toBeVisible();
    await expect(page).toHaveURL(/category=insurance/);
  }
  await checkWidths(page, testInfo, "history-filtered", "History");
});

test("creates, filters and closes action items with a resolving event", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m5-actions", testInfo));
  await page.goto("/maintenance");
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
  await panel.getByLabel("Type").selectOption("issue");
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText("Issue · Open · High priority");
  await expect(items.first()).toContainText("Estimated €120.00 (not an expense)");

  await items.first().getByRole("button", { name: "Close" }).click();
  const close = page.getByRole("dialog", { name: "Edit action item" });
  await expect(close.getByLabel("Status")).toHaveValue("completed");
  await close
    .getByLabel("Resolved by service event")
    .selectOption({ label: "14 Feb 2026 · Synthetic brake fluid flush" });
  await close.getByRole("button", { name: "Save action item" }).click();
  await expect(close).toBeHidden();
  await expect(panel).toContainText("No action items match these filters.");
  await panel.getByLabel("Status").selectOption("completed");
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText(
    "Resolved by 14 Feb 2026 · Synthetic brake fluid flush"
  );
  await expect(page.getByTestId("history-costs")).toHaveCount(0);
  await checkWidths(page, testInfo, "action-items", "Maintenance");

  await page.goto("/");
  const open = page.getByTestId("overview-action-items");
  await expect(open).toContainText("Synthetic wax");
  await expect(open).not.toContainText("Synthetic brake squeal");
});

test("quick actions enable the three new record forms and keep later actions disabled", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m5-actions", testInfo));
  const trigger = quickActionsTrigger(page, testInfo);
  await trigger.click();
  const menu = page.getByRole("dialog", { name: "Quick actions" });
  for (const name of [/Record odometer/, /Log maintenance/, /Add expense/, /Add action item/])
    await expect(menu.getByRole("button", { name })).toBeEnabled();
  for (const name of [/Add refuel/, /Switch tire set/, /Add photo/]) {
    const button = menu.getByRole("button", { name });
    await expect(button).toBeDisabled();
    await expect(button).toContainText(/Available in Milestone \d+/);
  }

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

test("confirms an unverified VIN correction and explains a BMW-verified VIN lock", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m5-vin", testInfo));
  await page.goto("/settings");
  const unverified = page
    .getByRole("heading", { name: "Synthetic M5 car", exact: true })
    .locator("xpath=ancestor::section[1]");
  await unverified.getByText("Edit vehicle information").click();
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
  await locked.getByLabel("Private VIN").fill("WBAE2EVRF00000002");
  await locked.getByRole("button", { name: "Save vehicle" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /verified by BMW/ })).toHaveText(
    "This VIN was verified by BMW. To track a different car, add it as a new vehicle."
  );
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  // The server enforces the same policy without the UI.
  const origin = new URL(page.url()).origin;
  const vehicles = (await (await page.request.get("/api/v1/vehicles")).json()) as {
    data: Array<{ id: string; model: string; vin: string | null }>;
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
    data: body("WBAE2EUNV00000003", "Synthetic M5 car"),
    headers: { origin }
  });
  expect(unconfirmed.status()).toBe(409);
  expect(((await unconfirmed.json()) as { error: { code: string } }).error.code).toBe(
    "vin_correction_confirmation_required"
  );
  const lockedPatch = await page.request.patch(`/api/v1/vehicles/${verified?.id}`, {
    data: { ...body("WBAE2EVRF00000003", "Synthetic verified car"), confirmVinCorrection: true },
    headers: { origin }
  });
  expect(lockedPatch.status()).toBe(409);
  expect(((await lockedPatch.json()) as { error: { code: string } }).error.code).toBe("vin_locked");
  await checkWidths(page, testInfo, "settings-vin", "Settings");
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
          baselineKm: null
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
          resolvedByEventId: null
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
