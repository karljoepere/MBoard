import { tmpdir } from "node:os";
import { join } from "node:path";

import { syntheticJpegWithGps, syntheticPdf } from "@mboard/integrations/testing";
import { expect, test, type Locator, type Page, type TestInfo } from "./fixtures";

import { accountEmail, openPage, reviewScreenshot, signIn } from "./helpers";

// Milestone 9: the Modifications page (ADR-021). One synthetic account per project
// (`e2e-m9-<project>`, desktop and mobile) owns a car acquired on 8 Jul 2024 at 60,000 km without
// modifications (see `seedModificationFixtures`); the tests run in order and build on each other.
// A second account (`e2e-m9-other-<project>`) owns one modification for the cross-tenant checks.

test.describe.configure({ mode: "serial" });

const MUTATION_TIMEOUT = 30_000;

// Sign in once per project and reuse the session (as the Fuel spec does): signing in before every
// test can reach the sign-in rate limit when the full suite runs on two workers.
const storageState = join(
  tmpdir(),
  `mboard-e2e-m9-${process.env.TEST_WORKER_INDEX ?? "main"}.json`
);
test.use({ storageState });

test.beforeAll(async ({ browser }, testInfo) => {
  if (testInfo.project.name === "tablet") return;
  const baseURL = testInfo.project.use.baseURL;
  if (!baseURL) throw new Error("The Playwright baseURL is not configured.");
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await signIn(page, accountEmail("m9", testInfo));
  await context.storageState({ path: storageState });
  await context.close();
});

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name === "tablet", "M9 flows run on desktop and mobile.");
});

function dialog(page: Page, name: string): Locator {
  return page.getByRole("dialog", { name });
}

async function gotoModifications(page: Page, query = "") {
  await openPage(page, `/modifications${query}`);
  await expect(page.getByRole("heading", { level: 1, name: "Modifications" })).toBeVisible();
}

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
  await reviewScreenshot(page, `m9-${label}-${testInfo.project.name}`);
  const original = page.viewportSize();
  const extra = testInfo.project.name === "desktop" ? 1024 : 320;
  if (original) {
    await page.setViewportSize({ width: extra, height: original.height });
    await expectNoHorizontalOverflow(page, `${extra}px ${label}`);
    await reviewScreenshot(page, `m9-${label}-${extra}`);
    await page.setViewportSize(original);
  }
}

/**
 * Saves a dialog form and waits until the dialog's `router.refresh()` response has finished, so a
 * following navigation does not abort a response that is still streaming (as in M7).
 */
async function saveDialog(page: Page, form: Locator, name: string) {
  await settled(page, async () => {
    await form.getByRole("button", { name }).click();
    await expect(form).toBeHidden({ timeout: MUTATION_TIMEOUT });
  });
}

/** Runs an action that refreshes or navigates in the app and waits for that response to end. */
async function settled(page: Page, action: () => Promise<void>) {
  const response = page.waitForResponse(
    (candidate) => {
      const headers = candidate.request().headers();
      return headers.rsc === "1" && headers["next-router-prefetch"] === undefined;
    },
    { timeout: MUTATION_TIMEOUT }
  );
  await action();
  await (await response).finished();
}

function row(page: Page, name: string): Locator {
  return page.getByTestId("modification-row").filter({ hasText: name });
}

async function openDetail(page: Page, name: string) {
  await row(page, name).click();
  await expect(page.getByTestId("modification-detail")).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
}

test("empty state, then add a modification with custom fields and month precision", async ({
  page
}, testInfo) => {
  await gotoModifications(page);
  const empty = page.getByTestId("modifications-empty");
  await expect(empty).toContainText("No modifications yet.");
  await expect(empty).toContainText("Record parts fitted to the car");
  await expect(page.getByTestId("modification-filters")).toHaveCount(0);
  // Exactly one Add button: the header's (the empty card has none of its own).
  await expect(page.getByRole("button", { name: "Add modification" })).toHaveCount(1);
  await expect(empty.getByRole("button")).toHaveCount(0);
  await checkWidths(page, testInfo, "empty");

  // Escape closes the dialog and focus returns to the trigger.
  const header = page.getByTestId("page-actions").getByRole("button", { name: "Add modification" });
  await header.click();
  const add = dialog(page, "Add modification");
  await expect(add).toBeVisible();
  // Hints instead of example placeholders.
  for (const label of ["Name", "Brand", "Part number", "Link"])
    expect(
      await add.getByRole("textbox", { name: new RegExp(`^${label}`) }).getAttribute("placeholder")
    ).toBeNull();
  await page.keyboard.press("Escape");
  await expect(add).toBeHidden();
  await expect(header).toBeFocused();

  await header.click();
  await expect(add).toBeVisible();
  await add.getByRole("textbox", { name: /^Name/ }).fill("Synthetic cat-back exhaust");
  await add.getByLabel("Category").selectOption({ label: "Exhaust" });
  await add.getByLabel("Brand").fill("Synthetic Brand");
  await add.getByLabel("Part number").fill("SYN-123");
  await add.getByRole("textbox", { name: /^Link/ }).fill("javascript:alert(1)");
  const installed = add.getByTestId("installed-fields");
  await installed.getByLabel("Only the month is known").check();
  await installed.getByLabel("Month", { exact: true }).fill("2025-06");
  await installed.getByLabel("Odometer (km, optional)").fill("68500");
  await installed.getByRole("radio", { name: "About" }).check();
  await add.getByRole("radio", { name: "Yes" }).check();
  await add.getByRole("button", { name: "Add field" }).click();
  await add.getByRole("button", { name: "Add field" }).click();
  const rows = add.getByTestId("custom-field-row");
  await rows.nth(0).getByLabel("Label").fill("Sound level");
  await rows.nth(0).getByLabel("Value").fill("Synthetic 98 dB");
  await rows.nth(1).getByLabel("Label").fill("Tips");
  await rows.nth(1).getByLabel("Value").fill("Synthetic carbon");
  await add.getByRole("button", { name: "Add modification" }).click();
  // An unsafe link is refused before sending.
  await expect(add.getByRole("alert")).toHaveText(
    "Enter a link that starts with http:// or https://."
  );
  await add.getByRole("textbox", { name: /^Link/ }).fill("https://shop.example.com/parts/syn-123");
  await saveDialog(page, add, "Add modification");

  const added = row(page, "Synthetic cat-back exhaust");
  await expect(added).toContainText("Exhaust · Synthetic Brand · Jun 2025");
  await expect(added.getByTestId("modification-cost")).toHaveText("No linked expenses");
  await expect(added.getByRole("img", { name: "Exhaust" })).toHaveAttribute("title", "Exhaust");
  await expect(page.getByRole("link", { name: "Installed (1)" })).toHaveAttribute(
    "aria-current",
    "page"
  );
  await expect(page.getByRole("link", { name: "Removed (0)" })).toBeVisible();
  await expect(page.getByRole("link", { name: "All (1)" })).toBeVisible();
  // An empty chip is one line of text; the header button stays the only Add button.
  await page.getByRole("link", { name: "Removed (0)" }).click();
  await expect(page).toHaveURL(/status=removed/);
  await expect(page.getByTestId("modifications-filter-empty")).toHaveText(
    "No removed modifications."
  );
  await expect(page.getByRole("button", { name: "Add modification" })).toHaveCount(1);
  await gotoModifications(page);

  await openDetail(page, "Synthetic cat-back exhaust");
  const detail = page.getByTestId("modification-detail");
  await expect(detail.getByTestId("modification-installed")).toHaveText("Jun 2025≈68,500 km");
  await expect(detail.getByTestId("modification-custom-fields")).toContainText("Sound level");
  await expect(detail.getByTestId("modification-custom-fields")).toContainText("Synthetic carbon");
  const link = detail.getByTestId("modification-link");
  await expect(link).toContainText("shop.example.com");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(detail.getByRole("region", { name: "Details" })).toContainText(
    "Original part keptYes"
  );
  await expect(detail.getByTestId("modification-cost-total")).toHaveText("No linked expenses");
  await expect(detail.getByRole("button", { name: "Delete" })).toBeVisible();
  await page.getByRole("link", { name: "Back to Modifications" }).click();
  await expect(page.getByTestId("modifications-list")).toBeVisible();
});

test("a part fitted before ownership, then deleted", async ({ page }) => {
  // The deep link opens the dialog (which hides the page behind it from assistive technology).
  await openPage(page, "/modifications?add=modification");
  const add = dialog(page, "Add modification");
  await expect(add).toBeVisible();
  await add.getByRole("textbox", { name: /^Name/ }).fill("Synthetic strut brace");
  await add.getByLabel("Category").selectOption({ label: "Suspension" });
  await add.getByLabel("Fitted before I bought it").check();
  await expect(add.getByTestId("installed-fields")).toHaveCount(0);
  await saveDialog(page, add, "Add modification");

  const fitted = row(page, "Synthetic strut brace");
  await expect(fitted).toContainText("Suspension · Before 8 Jul 2024");
  await expect(fitted.getByTestId("modification-cost")).toHaveText("Came with the car");
  // Installed order: dated first, fitted before ownership last.
  await expect(page.getByTestId("modification-row").last()).toContainText("Synthetic strut brace");

  await openDetail(page, "Synthetic strut brace");
  const detail = page.getByTestId("modification-detail");
  await expect(detail.getByTestId("modification-installed")).toHaveText("Before 8 Jul 2024");
  await expect(detail.getByTestId("modification-cost-total")).toHaveText("Came with the car");
  // Original part kept is hidden while unknown; custom fields are hidden when empty.
  await expect(detail).not.toContainText("Original part kept");
  await expect(detail.getByRole("region", { name: "Custom fields" })).toHaveCount(0);
  await detail.getByRole("button", { name: "Delete" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Delete this modification?" });
  await confirm.getByRole("button", { name: "Delete modification" }).click();
  await expect(page).toHaveURL(/\/modifications$/, { timeout: MUTATION_TIMEOUT });
  await expect(row(page, "Synthetic strut brace")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Installed (1)" })).toBeVisible();
});

test("link an expense from the expense form and see the cost", async ({ page }, testInfo) => {
  await openPage(page, "/history");
  await page.getByTestId("page-actions").getByRole("button", { name: "Add expense" }).click();
  const expense = dialog(page, "Add expense");
  await expense.getByLabel("Category").selectOption({ label: "Modifications" });
  await expense.getByLabel("Amount (EUR)").fill("1500");
  await expense.getByLabel("Vendor or description").fill("Synthetic exhaust shop");
  await expense.getByRole("button", { name: /More details/ }).click();
  await expect(
    expense.getByText("An expense can belong to a tire set or a modification, not both.")
  ).toBeVisible();
  // A select's accessible name includes its selected option ("Modification No modification").
  const modification = expense.getByRole("combobox", { name: /^Modification/ });
  await modification.selectOption({ label: "Synthetic cat-back exhaust" });
  await saveDialog(page, expense, "Add expense");

  await gotoModifications(page);
  const linked = row(page, "Synthetic cat-back exhaust");
  await expect(linked.getByTestId("modification-cost")).toHaveText("€1,500.001 expense");
  await checkWidths(page, testInfo, "list");
  await openDetail(page, "Synthetic cat-back exhaust");
  const detail = page.getByTestId("modification-detail");
  await expect(detail.getByTestId("modification-cost-total")).toHaveText("€1,500.00 (1 expense)");
  const expenses = detail.getByTestId("modification-expenses");
  await expect(expenses).toContainText("Synthetic exhaust shop");
  await expect(expenses).toContainText("Modifications");
  await expect(expenses).toContainText("€1,500.00");
  // Linked expenses keep the record: no Delete, and the page says why.
  await expect(detail.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await expect(detail.getByTestId("modification-delete-note")).toContainText(
    "Linked expenses or files keep this record."
  );
  await checkWidths(page, testInfo, "detail");
  await expenses.getByRole("link").first().click();
  await expect(page).toHaveURL(/\/history\?entry=expense%3A/, { timeout: MUTATION_TIMEOUT });
  await expect(page.getByTestId("history-detail")).toContainText("€1,500.00");
});

test("mark as removed moves the modification to the Removed chip", async ({ page }) => {
  await gotoModifications(page);
  await openDetail(page, "Synthetic cat-back exhaust");
  const detail = page.getByTestId("modification-detail");
  const trigger = detail.getByRole("button", { name: "Mark as removed" });
  await trigger.click();
  const remove = dialog(page, "Mark as removed");
  const removed = remove.getByTestId("removed-fields");
  await removed.getByLabel("Only the month is known").check();
  await removed.getByLabel("Month", { exact: true }).fill("2026-01");
  await remove.getByLabel("Note").fill("Synthetic: too loud.");
  await saveDialog(page, remove, "Mark as removed");
  await expect(detail.getByTestId("modification-status")).toHaveText("Removed Jan 2026");
  await expect(detail.getByRole("button", { name: "Mark as removed" })).toHaveCount(0);
  await expect(detail.getByRole("region", { name: "Notes" })).toContainText("Synthetic: too loud.");

  await page.getByRole("link", { name: "Back to Modifications" }).click();
  await expect(page.getByRole("link", { name: "Installed (0)" })).toBeVisible();
  await expect(page.getByTestId("modifications-filter-empty")).toHaveText(
    "No installed modifications."
  );
  await expect(page.getByRole("button", { name: "Add modification" })).toHaveCount(1);
  await page.getByRole("link", { name: "Removed (1)" }).click();
  await expect(page).toHaveURL(/status=removed/);
  await expect(row(page, "Synthetic cat-back exhaust").getByTestId("removed-label")).toHaveText(
    "Removed Jan 2026"
  );
  await settled(page, async () => {
    await page.getByRole("link", { name: "All (1)" }).click();
  });
  await expect(row(page, "Synthetic cat-back exhaust")).toBeVisible();
});

test("attach a photo and a PDF to a modification", async ({ page }) => {
  await gotoModifications(page, "?status=all");
  await openDetail(page, "Synthetic cat-back exhaust");
  const files = page.getByRole("region", { name: "Photos and documents of this modification" });
  const picker = files.getByLabel("Attach file to this modification");
  // Photos and PDFs are both accepted (not image-only like tire-set photos).
  await expect(picker).toHaveAttribute("accept", /application\/pdf/);
  await settled(page, async () => {
    await picker.setInputFiles({
      name: "Synthetic exhaust.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.from(await syntheticJpegWithGps({ width: 400, height: 300, orientation: 1 }))
    });
  });
  await expect(files.getByRole("link", { name: /View Synthetic exhaust/ })).toBeVisible({
    timeout: MUTATION_TIMEOUT
  });
  await settled(page, async () => {
    await picker.setInputFiles({
      name: "Synthetic invoice.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(syntheticPdf("synthetic e2e modification invoice"))
    });
  });
  await expect(files.getByRole("link", { name: /Download Synthetic invoice/ })).toBeVisible({
    timeout: MUTATION_TIMEOUT
  });
  // Newest first; uploaded photos are re-encoded without metadata (M5b).
  await expect(files.getByTestId("attachment-name")).toHaveText([
    "Synthetic invoice.pdf",
    "Synthetic exhaust.webp"
  ]);
  await reviewScreenshot(page, `m9-detail-files-${test.info().project.name}`);
});

test("refuses forged and cross-tenant modification identifiers through the API", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The API checks run once.");
  await gotoModifications(page);
  const origin = new URL(page.url()).origin;
  const vehicles = await page.request.get("/api/v1/vehicles");
  const vehicleId = ((await vehicles.json()) as { data: Array<{ id: string }> }).data[0]?.id ?? "";
  const own = await page.request.get(`/api/v1/vehicles/${vehicleId}/modifications`);
  expect(own.status()).toBe(200);
  const ownChoices = ((await own.json()) as { data: Array<{ id: string; status: string }> }).data;
  expect(ownChoices.length).toBeGreaterThan(0);
  const ownId = ownChoices[0]?.id ?? "";

  const other = await page
    .context()
    .browser()
    ?.newContext({ baseURL: origin, storageState: { cookies: [], origins: [] } });
  if (!other) throw new Error("No browser context.");
  const otherPage = await other.newPage();
  await signIn(otherPage, accountEmail("m9-other", testInfo));
  const otherVehicles = await otherPage.request.get("/api/v1/vehicles");
  const otherVehicleId =
    ((await otherVehicles.json()) as { data: Array<{ id: string }> }).data[0]?.id ?? "";
  const otherChoices = await otherPage.request.get(
    `/api/v1/vehicles/${otherVehicleId}/modifications`
  );
  const otherId =
    ((await otherChoices.json()) as { data: Array<{ id: string }> }).data[0]?.id ?? "";
  expect(otherId).not.toBe("");
  await other.close();

  const headers = { origin, "content-type": "application/json" };
  const body = {
    name: "Forged",
    category: "other",
    brand: null,
    partNumber: null,
    url: null,
    notes: null,
    status: "installed",
    fittedBeforeOwnership: false,
    installed: { on: null, precision: null, km: null, kmPrecision: null },
    removed: { on: null, precision: null, km: null, kmPrecision: null },
    originalPartKept: null,
    customFields: []
  };
  // Another owner's vehicle lists nothing and refuses writes; their record is not found.
  expect(
    await (await page.request.get(`/api/v1/vehicles/${otherVehicleId}/modifications`)).json()
  ).toEqual({ data: [] });
  expect(
    (
      await page.request.post(`/api/v1/vehicles/${otherVehicleId}/modifications`, {
        headers,
        data: { ...body, idempotencyKey: crypto.randomUUID() }
      })
    ).status()
  ).toBe(404);
  expect(
    (
      await page.request.patch(`/api/v1/vehicles/${vehicleId}/modifications/${otherId}`, {
        headers,
        data: { ...body, updatedAt: "2026-01-01T00:00:00Z" }
      })
    ).status()
  ).toBe(404);
  expect(
    (
      await page.request.delete(`/api/v1/vehicles/${vehicleId}/modifications/${otherId}`, {
        headers
      })
    ).status()
  ).toBe(404);
  // An expense cannot point at another owner's modification.
  const forgedExpense = await page.request.post(`/api/v1/vehicles/${vehicleId}/expenses`, {
    headers,
    data: {
      occurredOn: "2026-01-01",
      category: "modifications",
      amountCents: 100,
      description: null,
      eventId: null,
      tireSetId: null,
      modificationId: otherId,
      idempotencyKey: crypto.randomUUID()
    }
  });
  expect(forgedExpense.status()).toBe(400);
  expect(((await forgedExpense.json()) as { error: { code: string } }).error.code).toBe(
    "invalid_modification"
  );
  // Another owner's modification is not an attachment target.
  const forgedUpload = await page.request.post(`/api/v1/vehicles/${vehicleId}/attachments`, {
    headers: { origin },
    multipart: {
      target: "modification",
      targetId: otherId,
      file: {
        name: "forged.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from(syntheticPdf("synthetic forged upload"))
      }
    }
  });
  expect(forgedUpload.status()).toBe(404);
  // A modification in use is refused with 409; mutations need the exact Origin.
  const inUse = await page.request.delete(`/api/v1/vehicles/${vehicleId}/modifications/${ownId}`, {
    headers
  });
  expect(inUse.status()).toBe(409);
  expect(((await inUse.json()) as { error: { code: string } }).error.code).toBe(
    "modification_in_use"
  );
  expect(
    (await page.request.delete(`/api/v1/vehicles/${vehicleId}/modifications/${ownId}`)).status()
  ).toBe(403);
  expect((await page.request.get(`/api/v1/vehicles/not-a-uuid/modifications`)).status()).toBe(400);
  // Anonymous requests are refused.
  const anonymous = await page
    .context()
    .browser()
    ?.newContext({ baseURL: origin, storageState: { cookies: [], origins: [] } });
  if (!anonymous) throw new Error("No browser context.");
  expect(
    (await anonymous.request.get(`/api/v1/vehicles/${vehicleId}/modifications`)).status()
  ).toBe(401);
  await anonymous.close();
});

test("each category shows its icon with the label as name and tooltip", async ({
  page
}, testInfo) => {
  // One synthetic modification for each category but Exhaust (the removed exhaust is already
  // there), so the All chip lists all nine category icons for the review screenshots.
  await gotoModifications(page);
  const origin = new URL(page.url()).origin;
  const vehicles = await page.request.get("/api/v1/vehicles");
  const vehicleId = ((await vehicles.json()) as { data: Array<{ id: string }> }).data[0]?.id ?? "";
  const categories = [
    ["suspension", "Suspension"],
    ["brakes", "Brakes"],
    ["intake_engine", "Intake and engine"],
    ["wheels_hubs", "Wheels and hubs"],
    ["exterior", "Exterior"],
    ["interior", "Interior"],
    ["electronics_coding", "Electronics and coding"],
    ["other", "Other"]
  ] as const;
  for (const [category, label] of categories) {
    const created = await page.request.post(`/api/v1/vehicles/${vehicleId}/modifications`, {
      headers: { origin, "content-type": "application/json" },
      data: {
        name: `Synthetic ${label.toLowerCase()} part`,
        category,
        brand: null,
        partNumber: null,
        url: null,
        notes: null,
        status: "installed",
        fittedBeforeOwnership: false,
        installed: { on: null, precision: null, km: null, kmPrecision: null },
        removed: { on: null, precision: null, km: null, kmPrecision: null },
        originalPartKept: null,
        customFields: [],
        idempotencyKey: crypto.randomUUID()
      }
    });
    expect(created.status(), category).toBe(201);
  }

  await gotoModifications(page, "?status=all");
  const list = page.getByTestId("modifications-list");
  await expect(list.getByTestId("modification-category-icon")).toHaveCount(9);
  for (const label of ["Exhaust", ...categories.map(([, label]) => label)]) {
    const icon = list.getByRole("img", { name: label, exact: true });
    await expect(icon, label).toHaveCount(1);
    await expect(icon, label).toHaveAttribute("title", label);
    await expect(icon.locator("svg"), label).toHaveAttribute("aria-hidden", "true");
  }
  await checkWidths(page, testInfo, "list-categories");
});
