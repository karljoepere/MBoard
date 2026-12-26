import { randomUUID } from "node:crypto";

import { expect, test, type Page, type TestInfo } from "./fixtures";

import {
  LONG_FLOW_TIMEOUT,
  accountEmail,
  expectActionIcons,
  expectPageActionRow,
  expectSingleAddAction,
  openPage,
  reloadPage,
  reviewScreenshot,
  signIn
} from "./helpers";

// Milestone 12d: email reminders (ADR-028) and the icon tidy-up. One synthetic owner per project
// (`e2e-m12d-<project>`) with a car and one open task whose deadline is today, so a preview always
// has exactly one line. Emails are captured (EMAIL_DELIVERY_MODE=capture), never sent. The daily
// run itself is covered by reminders.integration.test.ts.

test.describe.configure({ mode: "serial" });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name === "tablet", "M12d flows run on desktop and mobile.");
});

/** 1440, 768 and 390 px (desktop) or the phone's own width, without horizontal overflow. */
async function reviewWidths(page: Page, testInfo: TestInfo, name: string) {
  const original = page.viewportSize();
  const desktop = testInfo.project.name === "desktop";
  for (const width of desktop ? [1440, 768, 390] : [390]) {
    if (desktop) await page.setViewportSize({ width, height: original?.height ?? 900 });
    const dimensions = await page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth
    }));
    expect(dimensions.scrollWidth, `${width}px ${name}`).toBeLessThanOrEqual(
      dimensions.clientWidth
    );
    await reviewScreenshot(page, `m12d-${name}-${width}${desktop ? "" : "-mobile"}`);
  }
  if (original) await page.setViewportSize(original);
}

test("Email reminders: switches save at once, a failure flips nothing, previews are limited", async ({
  page
}, testInfo) => {
  test.setTimeout(LONG_FLOW_TIMEOUT);
  const email = accountEmail("m12d", testInfo);
  await signIn(page, email);
  await openPage(page, "/settings/account");

  // Between Two-factor sign-in and Active sessions.
  const headings = await page.getByRole("heading", { level: 2 }).allTextContents();
  expect(headings.indexOf("Email reminders")).toBe(headings.indexOf("Two-factor sign-in") + 1);
  expect(headings.indexOf("Active sessions")).toBe(headings.indexOf("Email reminders") + 1);

  const card = page.getByTestId("reminders-card");
  const maintenance = card.getByRole("switch", { name: "Maintenance" });
  const deadlines = card.getByRole("switch", { name: "Issues and tasks with a deadline" });
  const bmw = card.getByRole("switch", { name: "BMW connection" });
  await expect(card).toContainText("Sent at 08:00 when something is due.");
  for (const control of [maintenance, deadlines, bmw]) await expect(control).toBeChecked();
  await reviewWidths(page, testInfo, "settings-account");

  await maintenance.click();
  await expect(card).toContainText("Maintenance: off. Saved.");
  await expect(maintenance).not.toBeChecked();
  await reloadPage(page);
  await expect(maintenance).not.toBeChecked();
  await expect(deadlines).toBeChecked();
  await expect(bmw).toBeChecked();

  // A failed save says so and leaves the switch where it was, here and on the server.
  await page.route("**/api/v1/reminder-preferences", (route) => route.abort());
  await bmw.click();
  await expect(card.getByRole("alert")).toBeVisible();
  await expect(bmw).toBeChecked();
  await page.unroute("**/api/v1/reminder-preferences");
  await reloadPage(page);
  await expect(bmw).toBeChecked();

  await maintenance.click();
  await expect(card).toContainText("Maintenance: on. Saved.");
  await expect(maintenance).toBeChecked();

  // Three previews a day; the fourth is refused with the reason.
  const preview = card.getByRole("button", { name: "Send me a preview" });
  for (let sent = 1; sent <= 3; sent += 1) {
    const response = page.waitForResponse("**/api/v1/reminder-preferences/preview");
    await preview.click();
    expect((await response).status()).toBe(200);
    await expect(card).toContainText("Preview sent to your email.");
    await expect(preview).toBeEnabled();
  }
  await preview.click();
  await expect(card.getByRole("alert")).toContainText("You can send 3 previews a day.");

  await page.goto(`/dev/mailbox?recipient=${encodeURIComponent(email)}`);
  // The mailbox also holds the confirmation email from the account's sign-up.
  const emails = page.getByRole("article").filter({ hasText: "reminder for" });
  await expect(emails).toHaveCount(3);
  await expect(emails.first()).toContainText("1 reminder for Synthetic M12d car");
  await expect(emails.first()).toContainText("Synthetic reminder task");
  await expect(emails.first()).toContainText("Change them in Settings › Account:");
});

test("a reminder's link opens its task, and says so when it isn't on this vehicle", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m12d", testInfo));
  await openPage(page, "/maintenance");
  const vehicleItems = page.getByTestId("action-item");
  await expect(page.getByTestId("linked-item-missing")).toHaveCount(0);

  // The link as the email writes it.
  await page.goto(`/dev/mailbox?recipient=${encodeURIComponent(accountEmail("m12d", testInfo))}`);
  const text = await page.getByRole("article").first().innerText();
  const link = /\/maintenance\?item=[0-9a-f-]{36}/.exec(text)?.[0];
  expect(link).toBeTruthy();
  await openPage(page, link ?? "/maintenance");
  const item = vehicleItems.filter({ hasText: "Synthetic reminder task" });
  await expect(item).toBeInViewport();
  await expect(item.getByTestId("action-item-toggle")).toHaveAttribute("aria-expanded", "true");

  await openPage(page, `/maintenance?item=${randomUUID()}`);
  await expect(page.getByTestId("linked-item-missing")).toContainText(
    "That issue or task isn’t on this vehicle."
  );
});

test("page-level Add buttons carry the plus icon and Log maintenance the wrench", async ({
  page
}, testInfo) => {
  test.setTimeout(LONG_FLOW_TIMEOUT);
  await signIn(page, accountEmail("m12d", testInfo));

  await openPage(page, "/maintenance");
  await expectActionIcons(page, { "Log maintenance": "wrench", "Add schedule": "plus" });
  await expectPageActionRow(page, testInfo, ["Log maintenance", "Add schedule"]);
  await reviewWidths(page, testInfo, "maintenance");

  await openPage(page, "/history");
  await expectActionIcons(page, { "Log maintenance": "wrench", "Add expense": "plus" });
  await expectPageActionRow(page, testInfo, ["Log maintenance", "Add expense"]);
  await reviewWidths(page, testInfo, "history");

  await openPage(page, "/wheels-tires");
  await expectActionIcons(page, { "Add tire set": "plus" });
  await expectPageActionRow(page, testInfo, ["Switch tires", "Add tire set"]);
  await reviewWidths(page, testInfo, "wheels-tires");

  await openPage(page, "/modifications");
  await expectActionIcons(page, { "Add modification": "plus" });
  await expectSingleAddAction(page, testInfo, "page-actions", "Add modification");
  await reviewWidths(page, testInfo, "modifications");
});
