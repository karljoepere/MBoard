import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createDatabase } from "@mboard/db";

import { expect, test, type Locator, type Page } from "./fixtures";

import {
  accountEmail,
  e2ePassword,
  LONG_FLOW_TIMEOUT,
  openPage,
  reviewScreenshot,
  signIn
} from "./helpers";
import { LONG_WORD } from "./long-word";

/*
 * Milestone 12h (ADR-032): a wrong odometer reading and its correction, the question about a jump,
 * restoring an archived vehicle, an edit that someone else made meanwhile, a dropped connection in
 * every form that ignored it, long names on a phone, and the error page. Per project one account
 * with a manual-only car and one with names without spaces (seed.ts). The tests run in order.
 */
const stateFile = (kind: string) =>
  join(tmpdir(), `mboard-e2e-${kind}-${process.env.TEST_WORKER_INDEX ?? "main"}.json`);
test.use({ storageState: stateFile("m12h") });

test.beforeAll(async ({ browser }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (!baseURL) throw new Error("The Playwright baseURL is not configured.");
  for (const kind of ["m12h", "m12h-long"] as const) {
    const context = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] }
    });
    await signIn(await context.newPage(), accountEmail(kind, testInfo));
    await context.storageState({ path: stateFile(kind) });
    await context.close();
  }
});

const CONNECTION = /Check your connection and try again/;
const CAR = "Synthetic M12h car";
const SECOND_CAR = "Synthetic M12h second car";

/** The card of one car in My Garage. */
const garageCard = (page: Page, model: string) =>
  page.getByRole("heading", { name: model, exact: true }).locator("xpath=ancestor::section[1]");

/** A `datetime-local` value a number of days ago, at noon. */
const daysAgo = (days: number) =>
  `${new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)}T12:00`;

/** Lets no request for `url` arrive while `action` runs. */
async function withCutConnection(page: Page, url: string, action: () => Promise<void>) {
  await page.route(url, (route) => route.abort("connectionreset"));
  await action();
  await page.unroute(url);
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const { client, scroll } = await page.evaluate(() => ({
    client: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth
  }));
  expect.soft(scroll, `${label} overflows`).toBeLessThanOrEqual(client);
}

test("a reading far above the last one is asked about, and a wrong one can be marked", async ({
  page
}, testInfo) => {
  test.setTimeout(LONG_FLOW_TIMEOUT);
  await openPage(page, "/settings/garage");
  const card = garageCard(page, CAR);
  const km = card.getByLabel("Kilometres");
  const add = card.getByRole("button", { name: "Add reading" });
  await expect(card.getByText("Tallinn time.")).toBeVisible();

  await km.fill("842100");
  await card.getByLabel("Measured at").fill(daysAgo(20));
  await add.click();
  const question = card.getByTestId("odometer-jump");
  await expect(question).toContainText(
    "That's 758,000 km more than the last reading. Save anyway?"
  );
  await reviewScreenshot(page, `m12h-jump-${testInfo.project.name}`);
  await question.getByRole("button", { name: "Back to edit" }).click();
  await expect(km).toHaveValue("842100");
  await expect(card.getByText("842,100 km")).toHaveCount(0);

  // Saved anyway: every figure follows the wrong value.
  await add.click();
  await question.getByRole("button", { name: "Save anyway" }).click();
  await expect(card.getByText("Reading recorded.")).toBeVisible();
  const wrong = card.getByRole("listitem").filter({ hasText: "842,100 km" });
  await expect(wrong).toBeVisible();
  // The next correct value is set aside because of it.
  await km.fill("84350");
  await card.getByLabel("Measured at").fill(daysAgo(2));
  await add.click();
  await expect(card.getByText(/needs chronological review/)).toBeVisible();

  await openPage(page, "/");
  await expect(page.getByText("842,100 km").first()).toBeVisible();
  await expect(page.getByTestId("overview-maintenance")).toContainText(/overdue/i);

  await openPage(page, "/settings/garage");
  const actions = wrong.getByRole("button", { name: /^Actions for 842,100 km, / });
  await actions.click();
  await page.getByRole("menuitem", { name: "Mark as wrong" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Mark this reading as wrong?" });
  await expect(confirm).toContainText("stays in the history");
  await confirm.getByRole("button", { name: "Mark as wrong" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(page.locator("#garage-status")).toHaveText(
    "Reading marked as wrong. It isn't used any more. 1 set-aside reading is used now."
  );
  await expect(wrong).toContainText(/Marked as wrong on/);
  await actions.click();
  await expect(page.getByRole("menuitem")).toHaveText(["Restore"]);
  await page.keyboard.press("Escape");
  await reviewScreenshot(page, `m12h-wrong-reading-${testInfo.project.name}`);

  await openPage(page, "/");
  await expect(page.getByText("84,350 km").first()).toBeVisible();
  await expect(page.getByTestId("overview-maintenance")).not.toContainText(/overdue/i);
  await openPage(page, "/maintenance");
  await expect(page.getByRole("main")).toContainText("5,650 km");
  // €1,000.00 ÷ (84,350 − 74,350) km.
  await openPage(page, "/statistics-expenses");
  await expect(page.getByTestId("expenses-cost-per-km")).toContainText("€0.10");
  await expect(page.getByTestId("expenses-cost-per-km")).toContainText("10,000 km");
});

test("Quick actions and Log maintenance ask the same question", async ({ page }) => {
  test.setTimeout(LONG_FLOW_TIMEOUT);
  await openPage(page, "/");
  await page.getByRole("button", { name: "Quick actions" }).click();
  await page.getByRole("button", { name: /^Record odometer/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Tallinn time.")).toBeVisible();
  await dialog.getByLabel("Kilometres").fill("184350");
  await withCutConnection(page, "**/odometer-readings", async () => {
    await dialog.getByRole("button", { name: "Save reading" }).click();
    await expect(dialog.getByText(CONNECTION)).toBeVisible();
    await expect(dialog.getByLabel("Kilometres")).toHaveValue("184350");
  });
  await dialog.getByRole("button", { name: "Save reading" }).click();
  await expect(dialog.getByTestId("odometer-jump")).toContainText("That's 100,000 km more");
  await page.keyboard.press("Escape");

  await openPage(page, "/maintenance");
  await page.getByRole("button", { name: "Log maintenance", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Log maintenance" });
  const odometer = form.getByLabel("Odometer (km)");
  const date = form.getByLabel("Date", { exact: true });
  await expect(odometer).toHaveValue("84350");
  // Another day: the prefilled value can't be that day's (4.18).
  await date.fill(daysAgo(200).slice(0, 10));
  await expect(odometer).toHaveValue("");
  await expect(form.getByText("Enter the kilometres of that day")).toBeVisible();
  const schedule = form.getByLabel("Work item 1 schedule");
  await schedule.selectOption({ label: "Engine oil and filter" });
  // A scheduled item without a description is asked about, not dropped.
  await form.getByLabel("Work item 1 description").fill(" ");
  await form.getByRole("button", { name: "Review" }).click();
  await expect(form.getByText(/linked to a schedule, or remove the item/)).toBeVisible();
  await form.getByLabel("Work item 1 description").fill("Synthetic oil change");
  await form.getByRole("button", { name: "Review" }).click();
  // 200 days ago is before the schedule's own starting point, 100 days ago.
  const summary = form.getByTestId("reset-summary");
  await expect(summary).toContainText("No schedule will be reset.");
  await expect(summary).toContainText("Engine oil and filter was also done later");
  await form.getByRole("button", { name: "Back to edit" }).click();
  await date.fill(daysAgo(1).slice(0, 10));
  await odometer.fill("184350");
  await form.getByRole("button", { name: "Review" }).click();
  await expect(summary).toContainText("These schedules will be reset:Engine oil and filter");
  await form.getByRole("button", { name: "Save maintenance" }).click();
  await expect(form.getByTestId("odometer-jump")).toContainText("That's 100,000 km more");
  await form.getByRole("button", { name: "Back to edit" }).click();
  await expect(odometer).toHaveValue("184350");
});

test("an edit that was made elsewhere meanwhile isn't overwritten", async ({ page }) => {
  await openPage(page, "/history");
  await page.getByText("Synthetic M12h visit").first().click();
  await page.getByRole("button", { name: "Edit event" }).click();
  const form = page.getByRole("dialog", { name: /Edit/ });
  await form.getByLabel("Workshop or performer").fill("First tab");
  // Another date offers to move the payment made on the old one.
  const move = form.getByLabel("Move its linked expense to this date too");
  await expect(move).toHaveCount(0);
  await form.getByLabel("Date", { exact: true }).fill(daysAgo(50).slice(0, 10));
  await expect(move).toBeChecked();

  // The other tab or device.
  const origin = new URL(page.url()).origin;
  const vehicles = (await (await page.request.get("/api/v1/vehicles")).json()) as {
    data: Array<{ id: string; model: string }>;
  };
  const base = `/api/v1/vehicles/${vehicles.data.find(({ model }) => model === CAR)?.id}`;
  const events = (await (await page.request.get(`${base}/service-events`)).json()) as {
    data: Array<{ id: string; occurredOn: string; updatedAt: string }>;
  };
  const event = events.data[0];
  const other = await page.request.patch(`${base}/service-events/${event?.id}`, {
    headers: { origin },
    data: {
      occurredOn: event?.occurredOn,
      odometerKm: null,
      odometerPrecision: null,
      performer: "Other tab",
      notes: null,
      workItems: [{ description: "Synthetic M12h visit", scheduleId: null, performed: true }],
      ownershipScope: "owner",
      occurredOnLatest: null,
      coverage: "none",
      updatedAt: event?.updatedAt
    }
  });
  expect(other.status()).toBe(200);

  await form.getByRole("button", { name: "Review" }).click();
  await expect(form.getByText("Its linked expense moves to the new date too.")).toBeVisible();
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form.getByText("This record was changed elsewhere. Reload it.")).toBeVisible();
  await form.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByText("Other tab").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("First tab")).toHaveCount(0);
});

test("an archived vehicle comes back", async ({ page }, testInfo) => {
  await openPage(page, "/settings/garage");
  const card = garageCard(page, SECOND_CAR);
  page.once("dialog", (dialog) => {
    expect(dialog.message()).toBe(
      "Archive this vehicle? It disappears from the dashboard until you restore it. History is kept."
    );
    void dialog.accept();
  });
  await card.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(card.getByText("Archived", { exact: true })).toBeVisible();
  await reviewScreenshot(page, `m12h-archived-${testInfo.project.name}`);
  await withCutConnection(page, "**/restore", async () => {
    await card.getByRole("button", { name: "Restore vehicle" }).click();
    await expect(page.locator("#garage-status")).toContainText(CONNECTION);
  });
  await card.getByRole("button", { name: "Restore vehicle" }).click();
  await expect(page.locator("#garage-status")).toHaveText("Vehicle restored.");
  await expect(card.getByText("Archived", { exact: true })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Archive", exact: true })).toBeVisible();
});

test("a dropped connection in My Garage and the vehicle selector", async ({ page }, testInfo) => {
  await openPage(page, "/settings/garage");
  const card = garageCard(page, CAR);
  const add = card.getByRole("button", { name: "Add reading" });
  await card.getByLabel("Kilometres").fill("84360");
  await card.getByLabel("Measured at").fill(daysAgo(1));
  await withCutConnection(page, "**/odometer-readings", async () => {
    await add.click();
    await expect(card.getByText(CONNECTION)).toBeVisible();
    await expect(add).toBeEnabled();
    await expect(card.getByLabel("Kilometres")).toHaveValue("84360");
  });
  await add.click();
  await expect(card.getByText("Reading recorded.")).toBeVisible();

  await withCutConnection(page, "**/select", async () => {
    await garageCard(page, SECOND_CAR).getByRole("button", { name: "Select vehicle" }).click();
    await expect(page.locator("#garage-status")).toContainText(CONNECTION);
  });
  if (testInfo.project.name !== "desktop") return;
  // The selector is in the sidebar.
  const selector = page.getByLabel("Selected vehicle");
  const before = await selector.inputValue();
  await withCutConnection(page, "**/select", async () => {
    await selector.selectOption({ index: 1 - (await selector.evaluate(selectedIndex)) });
    await expect(page.getByRole("complementary").getByText(CONNECTION)).toBeVisible();
    await expect(selector).toBeEnabled();
    await expect(selector).toHaveValue(before);
  });
});

const selectedIndex = (element: Element) => (element as HTMLSelectElement).selectedIndex;

test("a dropped connection in BMW settings and the session list", async ({ page }) => {
  await openPage(page, "/settings/bmw");
  const connect = page.getByRole("button", { name: "Connect synthetic mock" });
  await withCutConnection(page, "**/api/v1/bmw/**", async () => {
    await connect.click();
    await expect(page.getByRole("main").getByText(CONNECTION)).toBeVisible();
    await expect(connect).toBeEnabled();
  });

  await withCutConnection(page, "**/api/auth/list-sessions", async () => {
    await openPage(page, "/settings/account");
    await expect(page.getByRole("main").getByText(CONNECTION)).toBeVisible();
  });
  await page.getByRole("button", { name: "Retry" }).click();
  const current = page.getByTestId("session-row").filter({ hasText: "This device" });
  const signOut = current.getByRole("button", { name: /^Sign out/ });
  await withCutConnection(page, "**/api/auth/revoke-session", async () => {
    await signOut.click();
    await expect(page.getByRole("main").getByText(CONNECTION)).toBeVisible();
    await expect(signOut).toBeEnabled();
  });
});

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  /** Fills nothing itself: the form keeps what was typed and its button comes back. */
  async function expectCut(page: Page, url: string, button: string, typed: Locator, value: string) {
    const submit = page.getByRole("button", { name: button });
    await expect(submit).toBeEnabled();
    await typed.fill(value);
    await withCutConnection(page, url, async () => {
      await submit.click();
      await expect(page.getByText(CONNECTION)).toBeVisible();
      await expect(submit).toBeEnabled();
      await expect(typed).toHaveValue(value);
    });
  }

  test("a dropped connection in the password and invitation forms", async ({ page }) => {
    await openPage(page, "/forgot-password");
    await expectCut(
      page,
      "**/request-password-reset",
      "Request reset link",
      page.getByLabel("Email"),
      "someone@example.invalid"
    );
    await openPage(page, "/reset-password?token=synthetic-token");
    await expectCut(
      page,
      "**/api/auth/reset-password",
      "Set new password",
      page.getByLabel("New password"),
      e2ePassword
    );
    await openPage(
      page,
      `/accept-invitation?email=someone@example.invalid&token=${"synthetic".repeat(6)}`
    );
    await page.getByLabel("Password").fill(e2ePassword);
    await expectCut(
      page,
      "**/api/v1/auth/register",
      "Create invited account",
      page.getByLabel("Display name"),
      "Synthetic name"
    );
    await expect(page.getByLabel("Password")).toHaveValue(e2ePassword);
  });

  test("sign-in says when the server has a problem, not that the password is wrong", async ({
    page
  }) => {
    await openPage(page, "/login");
    await page.route("**/api/auth/sign-in/email", (route) => route.fulfill({ status: 500 }));
    await page.getByLabel("Email").fill("someone@example.invalid");
    await page.getByLabel("Password").fill(e2ePassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(
      page.getByText("MBoard can't be reached right now. Try again in a moment.")
    ).toBeVisible();
  });
});

test.describe("names without a space", () => {
  test.use({ storageState: stateFile("m12h-long") });

  test("fit every page, down to 320 px", async ({ page }, testInfo) => {
    test.setTimeout(LONG_FLOW_TIMEOUT);
    const original = page.viewportSize();
    for (const width of testInfo.project.name === "mobile" ? [390, 320] : [1440, 768]) {
      await page.setViewportSize({ width, height: original?.height ?? 844 });
      for (const path of [
        "/",
        "/maintenance",
        "/history",
        "/wheels-tires",
        "/statistics-expenses",
        "/fuel-consumption",
        "/modifications",
        "/settings/garage",
        "/settings/bmw"
      ]) {
        await openPage(page, path);
        await expectNoHorizontalOverflow(page, `${path} at ${width}px`);
        if (path !== "/history")
          await reviewScreenshot(page, `m12h-long${path.replaceAll("/", "-")}-${width}`);
      }
      await openPage(page, "/wheels-tires");
      await page.getByTestId("tire-set-row").first().click();
      await expect(page.getByTestId("tire-set-detail")).toBeVisible();
      await expectNoHorizontalOverflow(page, `a tire set at ${width}px`);
      await openPage(page, "/history");
      await page.getByRole("main").getByText(LONG_WORD).filter({ visible: true }).first().click();
      await expect(page.getByRole("button", { name: "Edit event" })).toBeVisible();
      await expectNoHorizontalOverflow(page, `a service event at ${width}px`);
    }
  });
});

test("a page that fails keeps the navigation and can be tried again", async ({
  page
}, testInfo) => {
  test.setTimeout(LONG_FLOW_TIMEOUT);
  const url = process.env.DATABASE_MIGRATION_URL ?? "";
  if (new URL(url).pathname !== "/mboard_test")
    throw new Error("The error page test requires the isolated mboard_test database.");
  const administrative = createDatabase(url);
  const policy = `e2e_fault_${randomUUID().slice(0, 8)}`;
  /** Makes reading this owner's rows of one table fail; every other account is unaffected. */
  const breakTable = async (table: string) => {
    const owner = await administrative.pool.query<{ id: string }>(
      "select id from users where email = $1",
      [accountEmail("m12h", testInfo)]
    );
    await administrative.pool.query(
      `create policy ${policy} on ${table} as restrictive for select using (owner_id <> '${owner.rows[0]?.id}' or 1 / (length(owner_id::text) - 36) = 1)`
    );
  };
  const repair = (table: string) =>
    administrative.pool.query(`drop policy if exists ${policy} on ${table}`);
  const failure = page.getByRole("heading", { name: "This page couldn't be loaded" });
  const retry = page.getByRole("button", { name: "Try again" });
  const heading = page.getByRole("heading", { level: 1, name: "Maintenance" });
  try {
    await breakTable("maintenance_schedules");
    await page.goto("/maintenance");
    await expect(failure).toBeVisible();
    // The dashboard's own navigation is still there.
    await expect(
      page.getByRole("navigation").getByRole("link", { name: "Overview" }).first()
    ).toBeVisible();
    await reviewScreenshot(page, `m12h-error-${testInfo.project.name}`);
    await repair("maintenance_schedules");
    await retry.click();
    await expect(heading).toBeVisible();

    // The layout itself needs the vehicles: a page of its own, which can be tried again too.
    await breakTable("vehicles");
    await page.goto("/maintenance");
    await expect(failure).toBeVisible();
    await repair("vehicles");
    await retry.click();
    await expect(heading).toBeVisible();
  } finally {
    await repair("maintenance_schedules");
    await repair("vehicles");
    await administrative.pool.end();
  }
});
