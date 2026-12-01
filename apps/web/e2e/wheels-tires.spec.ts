import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";

import { syntheticPdf } from "@mboard/integrations/testing";

import { accountEmail, signIn } from "./helpers";

// Milestone 6: Wheels & Tires, the switch flows, the expense link and the Overview cards. One
// mock-connected synthetic account per project (`e2e-m6-<project>`) runs the steps below in order;
// every brand, model and amount is synthetic. The session is saved per worker and reused, as in
// ui-polish.spec.ts, to keep the shared sign-in budget small.
test.describe.configure({ mode: "serial" });

const storageState = join(
  tmpdir(),
  `mboard-e2e-m6-${process.env.TEST_WORKER_INDEX ?? "main"}.json`
);
test.use({ storageState });

test.beforeAll(async ({ browser }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (!baseURL) throw new Error("The Playwright baseURL is not configured.");
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await signIn(page, accountEmail("m6", testInfo));
  await context.storageState({ path: storageState });
  await context.close();
});

const capture = process.env.MBOARD_CAPTURE_REVIEW === "1";

/** A cold `next dev` server compiles each new route on its first request. */
const MUTATION_TIMEOUT = 30_000;

async function screenshot(page: Page, name: string, fullPage = true) {
  if (capture)
    await page.screenshot({
      animations: "disabled",
      fullPage,
      path: `test-results/review-m6-${name}.png`
    });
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
  await screenshot(page, `${label}-${testInfo.project.name}`);
  const original = page.viewportSize();
  const extra =
    testInfo.project.name === "desktop" ? 1024 : testInfo.project.name === "mobile" ? 320 : null;
  if (extra && original) {
    await page.setViewportSize({ width: extra, height: original.height });
    await expectNoHorizontalOverflow(page, `${extra}px ${label}`);
    await screenshot(page, `${label}-${extra}`);
    await page.setViewportSize(original);
  }
}

function dialog(page: Page, name: string): Locator {
  return page.getByRole("dialog", { name });
}

async function gotoWheelsTires(page: Page) {
  await page.goto("/wheels-tires");
  await expect(page.getByRole("heading", { level: 1, name: "Wheels & Tires" })).toBeVisible();
}

/**
 * M6 follow-up: "Same front and rear" sits above the front fields; unticked, the rear fields
 * follow the front fields directly (never split by the checkbox). Numeric fields carry no example
 * placeholders that look like real values.
 */
async function expectAxleFieldOrder(form: Locator, groupTestId: string) {
  const checkbox = form.getByLabel("Same front and rear");
  await expect(checkbox).toBeChecked();
  const groups = form.getByTestId(groupTestId);
  await expect(groups).toHaveCount(1);
  const checkboxBox = await checkbox.boundingBox();
  const frontBox = await groups.first().boundingBox();
  expect((checkboxBox?.y ?? 0) < (frontBox?.y ?? 0)).toBe(true);
  for (const input of await groups.first().locator("input").all())
    expect(await input.getAttribute("placeholder")).toBeNull();
  await checkbox.uncheck();
  await expect(groups).toHaveCount(2);
  // The rear group is the front group's next sibling element.
  expect(
    await groups
      .first()
      .evaluate(
        (element, id) => element.nextElementSibling?.getAttribute("data-testid") === id,
        groupTestId
      )
  ).toBe(true);
  await expect(groups.nth(1).locator("legend")).toHaveText(/^Rear/);
  await checkbox.check();
  await expect(groups).toHaveCount(1);
}

async function fillSize(group: Locator, width: string, aspect: string, rim: string, marking = "") {
  await group.getByLabel("Width (mm)").fill(width);
  await group.getByLabel("Aspect ratio").fill(aspect);
  await group.getByLabel("Rim (in)").fill(rim);
  if (marking) await group.getByLabel("Load/speed (optional)").fill(marking);
}

test("adds wheels, a staggered set and a square set with new wheels inline", async ({
  page
}, testInfo) => {
  test.setTimeout(120_000);
  await gotoWheelsTires(page);
  await expect(page.getByTestId("no-current-setup")).toContainText(
    "No tire set is recorded on the car."
  );

  // Wheels with the same front and rear spec and no spacers.
  await page.getByRole("button", { name: "Add wheels" }).click();
  const addWheels = dialog(page, "Add wheels");
  await expectAxleFieldOrder(addWheels, "wheel-axle-fields");
  await addWheels.getByLabel("Brand").fill("Synthetic");
  await addWheels.getByLabel("Model").fill("Apex 1");
  await addWheels.getByLabel("Diameter (in)").fill("18");
  await addWheels.getByLabel("Width (in)").fill("9.5");
  await addWheels.getByLabel("Offset ET (mm)").fill("35");
  await expect(addWheels.getByLabel("Same front and rear")).toBeChecked();
  await addWheels.getByRole("button", { name: "Add wheels" }).click();
  await expect(addWheels).toBeHidden({ timeout: MUTATION_TIMEOUT });
  const wheelRow = page.getByTestId("wheel-set-row").filter({ hasText: "Synthetic Apex 1" });
  await expect(wheelRow).toContainText("18×9.5 ET35");
  await expect(wheelRow.getByTestId("wheel-spacers")).toHaveText("None");
  await expect(wheelRow.getByTestId("wheel-used-by")).toHaveText("No tire set");

  // A staggered winter set on those wheels, not on the car yet.
  await page.getByTestId("page-actions").getByRole("button", { name: "Add tire set" }).click();
  const addSet = dialog(page, "Add tire set");
  await expectAxleFieldOrder(addSet, "tire-size-fields");
  await addSet.getByLabel("Brand").fill("Synthetic");
  await addSet.getByLabel("Model").fill("Winter Grip");
  await addSet.getByLabel("Type").selectOption({ label: "Winter – friction" });
  await addSet.getByLabel("Same front and rear").uncheck();
  await fillSize(addSet.getByRole("group", { name: "Front size" }), "245", "40", "18", "97V");
  await fillSize(addSet.getByRole("group", { name: "Rear size" }), "265", "35", "18", "99V");
  await addSet
    .getByRole("combobox", { name: /^Wheels/ })
    .selectOption({ label: "Synthetic Apex 1" });
  const distance = addSet.getByRole("group", { name: "Distance on these tires so far" });
  await distance.getByRole("radio", { name: "About" }).check();
  await addSet.getByLabel("About (km)").fill("3000");
  await addSet.getByRole("button", { name: "Add tire set" }).click();
  await expect(addSet).toBeHidden({ timeout: MUTATION_TIMEOUT });

  // A square summer set whose wheels are added inline without losing the form.
  await page.getByTestId("page-actions").getByRole("button", { name: "Add tire set" }).click();
  await addSet.getByLabel("Brand").first().fill("Synthetic");
  await addSet.getByLabel("Model").first().fill("Summer Sport");
  await fillSize(addSet.getByRole("group", { name: "Size (front and rear)" }), "255", "35", "18");
  await addSet.getByRole("combobox", { name: /^Wheels/ }).selectOption({ label: "+ New wheels" });
  const inline = addSet.getByTestId("new-wheels-form");
  await inline.getByLabel("Brand").fill("Synthetic");
  await inline.getByLabel("Model").fill("Apex 2");
  await inline.getByLabel("Diameter (in)").fill("18");
  await inline.getByLabel("Front spacer (mm)").fill("12");
  await inline.getByRole("button", { name: "Save wheels" }).click();
  await expect(inline).toBeHidden();
  await expect(addSet.getByLabel("Model").first()).toHaveValue("Summer Sport");
  await expect(addSet.getByRole("combobox", { name: /^Wheels/ })).toHaveValue(/.+/);
  await addSet.getByRole("button", { name: "Add tire set" }).click();
  await expect(addSet).toBeHidden({ timeout: MUTATION_TIMEOUT });

  const rows = page.getByTestId("tire-set-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "Synthetic Winter Grip" })).toContainText("≈3,000 km");
  await expect(rows.filter({ hasText: "Synthetic Winter Grip" })).toContainText(
    "Winter – friction"
  );
  await expect(rows.filter({ hasText: "Synthetic Summer Sport" })).toContainText(
    "On Synthetic Apex 2 wheels"
  );
  // Spacers in one cell: "F 12 mm / R 0 mm" when front and rear differ.
  await expect(
    page
      .getByTestId("wheel-set-row")
      .filter({ hasText: "Synthetic Apex 2" })
      .getByTestId("wheel-spacers")
  ).toHaveText("F 12 mm / R 0 mm");
  await expectWheelsTable(page, testInfo);
  await checkWidths(page, testInfo, "wheels-tires-stored");
});

/**
 * M6 follow-up wheels list: from 768 px one row per wheel set with aligned columns Name | Front |
 * Rear | Spacers | Used by | actions under visible column headers; below 768 px compact stacked
 * blocks with their own labels.
 */
async function expectWheelsTable(page: Page, testInfo: TestInfo) {
  const table = page.getByRole("table", { name: "Wheels", exact: true });
  await expect(table).toBeVisible();
  // The header row is hidden (and not exposed) below 768 px, where each value has its own label.
  const headers = table.getByRole("columnheader", { includeHidden: true });
  await expect(headers).toHaveCount(6);
  const rows = table.getByTestId("wheel-set-row");
  const firstRow = rows.first();
  const name = firstRow.getByRole("rowheader");
  const cells = firstRow.getByRole("cell");
  await expect(cells).toHaveCount(5);
  if (testInfo.project.name === "mobile") {
    await expect(headers.first()).toBeHidden();
    // Stacked: each value below the name, at the same left edge, with its own visible label.
    const nameBox = await name.boundingBox();
    const frontBox = await cells.nth(0).boundingBox();
    expect((frontBox?.y ?? 0) > (nameBox?.y ?? 0)).toBe(true);
    expect(Math.abs((frontBox?.x ?? 0) - (nameBox?.x ?? 0))).toBeLessThanOrEqual(1);
    await expect(cells.nth(0)).toContainText("Front");
    return;
  }
  await expect(headers).toHaveText(["Name", "Front", "Rear", "Spacers", "Used by", "Actions"]);
  // One line per wheel set: name and values share the row; the columns line up with the headers
  // in every row.
  const headerXs = await headers.evaluateAll((elements) =>
    elements.slice(0, 5).map((element) => Math.round(element.getBoundingClientRect().x))
  );
  for (const row of await rows.all()) {
    const xs = await row
      .locator(":scope > [role=rowheader], :scope > [role=cell]")
      .evaluateAll((elements) =>
        elements.slice(0, 5).map((element) => Math.round(element.getBoundingClientRect().x))
      );
    expect(xs).toEqual(headerXs);
  }
  const nameBox = await name.boundingBox();
  const frontBox = await cells.nth(0).boundingBox();
  expect(Math.abs((frontBox?.y ?? 0) - (nameBox?.y ?? 0))).toBeLessThan(
    (nameBox?.height ?? 0) + 24
  );
  // Light separators only: no heavy table borders.
  expect(await table.evaluate((element) => getComputedStyle(element).borderTopWidth)).toBe("0px");
}

/**
 * M6 follow-up: from 1280 px Current setup and Tire sets sit side by side with equal heights, the
 * actions sit next to the Current setup title and the setup boxes size to their content; below
 * 1280 px the cards stack. The redrawn outline keeps about 1 : 2.4 proportions.
 */
async function expectCurrentSetupLayout(page: Page, testInfo: TestInfo) {
  const current = page.getByTestId("current-setup-card");
  const sets = page.getByTestId("tire-sets-card");
  const heading = current.getByRole("heading", { name: "Current setup" });
  const actions = current.getByTestId("current-setup-actions");
  await expect(actions.getByRole("link", { name: "Set details" })).toBeVisible();
  // "Switch tires" is only in the page header, not repeated in the card.
  await expect(current.getByRole("button", { name: "Switch tires" })).toHaveCount(0);
  await expect(
    page.getByTestId("page-actions").getByRole("button", { name: "Switch tires" })
  ).toBeVisible();
  const headingBox = await heading.boundingBox();
  const actionsBox = await actions.boundingBox();
  const sameRow = async () => {
    const h = await heading.boundingBox();
    const a = await actions.boundingBox();
    return (
      (a?.y ?? 0) < (h?.y ?? 0) + (h?.height ?? 0) && (a?.y ?? 0) + (a?.height ?? 0) > (h?.y ?? 0)
    );
  };
  if (testInfo.project.name !== "mobile") {
    expect(await sameRow()).toBe(true);
    expect((actionsBox?.x ?? 0) > (headingBox?.x ?? 0) + (headingBox?.width ?? 0)).toBe(true);
    const outlineBox = await page.getByTestId("car-outline").boundingBox();
    const ratio = (outlineBox?.height ?? 0) / (outlineBox?.width ?? 1);
    expect(ratio).toBeGreaterThan(2.3);
    expect(ratio).toBeLessThan(2.5);
  }
  const original = page.viewportSize();
  const widths = testInfo.project.name === "desktop" ? [1440, 1280, 1024] : [original?.width ?? 0];
  for (const width of widths) {
    if (original && width !== original.width)
      await page.setViewportSize({ width, height: original.height });
    const currentBox = await current.boundingBox();
    const setsBox = await sets.boundingBox();
    if (width >= 1280) {
      expect(Math.abs((currentBox?.y ?? 0) - (setsBox?.y ?? -10))).toBeLessThanOrEqual(1);
      expect(Math.abs((currentBox?.height ?? 0) - (setsBox?.height ?? -10))).toBeLessThanOrEqual(1);
      expect((setsBox?.x ?? 0) > (currentBox?.x ?? 0) + (currentBox?.width ?? 0) - 1).toBe(true);
      // The setup boxes size to their content: equal widths, narrower than the card's content.
      const front = await page.getByTestId("setup-front").boundingBox();
      const rear = await page.getByTestId("setup-rear").boundingBox();
      expect(Math.abs((front?.width ?? 0) - (rear?.width ?? -10))).toBeLessThanOrEqual(1);
      expect(front?.width ?? 0).toBeLessThan((currentBox?.width ?? 0) - 7 * 16);
    } else {
      expect((setsBox?.y ?? 0) >= (currentBox?.y ?? 0) + (currentBox?.height ?? 0) - 1).toBe(true);
    }
  }
  if (original) await page.setViewportSize(original);
}

test("mounts a set first, then switches with a fitting cost recorded as an expense", async ({
  page
}, testInfo) => {
  test.setTimeout(120_000);
  await gotoWheelsTires(page);

  // First mount: no set on the car, so there is no removal step.
  await page.getByTestId("page-actions").getByRole("button", { name: "Switch tires" }).click();
  const switchDialog = dialog(page, "Switch tires");
  await expect(switchDialog.getByTestId("switch-current")).toContainText("this is the first mount");
  await switchDialog.getByRole("radio", { name: /Synthetic Winter Grip/ }).check();
  // The nearest known reading fills the odometer.
  const nearest = switchDialog.getByTestId("nearest-reading");
  await expect(nearest).toContainText(
    /Nearest known reading: ≈64,500 km on \d{1,2} \w{3} \d{4} \(service, Synthetic Kungla\)/
  );
  await expect(nearest).not.toContainText(" · ");
  await nearest.getByRole("button", { name: /^Use / }).click();
  // A service reading from another day fills the km and sets About.
  await expect(switchDialog.getByLabel("Odometer (km)")).toHaveValue("64500");
  await expect(switchDialog.getByRole("radio", { name: "About" })).toBeChecked();
  await switchDialog.getByRole("button", { name: "Review switch" }).click();
  const review = switchDialog.getByTestId("switch-review");
  await expect(review).not.toContainText("Removes");
  await expect(review).toContainText("Mounts Synthetic Winter Grip on Synthetic Apex 1 wheels");
  await switchDialog.getByRole("button", { name: "Save tire switch" }).click();
  await expect(switchDialog).toBeHidden({ timeout: MUTATION_TIMEOUT });

  const front = page.getByTestId("setup-front");
  const rear = page.getByTestId("setup-rear");
  await expect(front).toContainText("Synthetic Winter Grip 245/40 R18");
  await expect(rear).toContainText("Synthetic Winter Grip 265/35 R18");
  await expect(front).toContainText("Synthetic Apex 1 18×9.5 ET35");
  await expect(front).toContainText("SpacersNone");
  await expect(page.getByTestId("current-setup-distance")).toContainText("on these tires");

  // The outline is shown beside the boxes from 768 px and not on phones.
  const outline = page.getByTestId("car-outline");
  await expectCurrentSetupLayout(page, testInfo);
  if (testInfo.project.name === "mobile") {
    await expect(outline).toBeHidden();
    const frontBox = await front.boundingBox();
    const rearBox = await rear.boundingBox();
    expect((rearBox?.y ?? 0) > (frontBox?.y ?? 0)).toBe(true);
  } else {
    await expect(outline).toBeVisible();
    await expect(outline).toHaveAttribute("aria-hidden", "true");
    const outlineBox = await outline.boundingBox();
    const frontBox = await front.boundingBox();
    expect((frontBox?.x ?? 0) > (outlineBox?.x ?? 0) + (outlineBox?.width ?? 0) - 1).toBe(true);
  }
  await checkWidths(page, testInfo, "wheels-tires");

  // Switch to the summer set with a fitting cost.
  await page.getByTestId("page-actions").getByRole("button", { name: "Switch tires" }).click();
  await expect(switchDialog.getByTestId("switch-current")).toContainText(
    "Synthetic Winter Grip on Synthetic Apex 1 wheels"
  );
  await switchDialog.getByRole("radio", { name: /Synthetic Summer Sport/ }).check();
  await switchDialog.getByLabel("Odometer (km)").fill("65200");
  await switchDialog.getByRole("radio", { name: "Exactly" }).check();
  await switchDialog.getByLabel("Amount (EUR)").fill("60");
  await switchDialog.getByLabel("Workshop or performer").fill("Synthetic Tyres");
  await screenshot(page, `switch-dialog-${testInfo.project.name}`, false);
  await switchDialog.getByRole("button", { name: "Review switch" }).click();
  await expect(review).toContainText("Removes Synthetic Winter Grip");
  await expect(review).toContainText("Mounts Synthetic Summer Sport on Synthetic Apex 2 wheels");
  await expect(review).toContainText(
    "Records a Wheels & Tires expense of €60.00 (Synthetic Tyres)"
  );
  await switchDialog.getByRole("button", { name: "Save tire switch" }).click();
  await expect(switchDialog).toBeHidden({ timeout: MUTATION_TIMEOUT });
  await expect(page.getByTestId("setup-front")).toContainText("Synthetic Summer Sport 255/35 R18");
  await expect(page.getByTestId("setup-front")).toContainText("Spacers12 mm");
  await expect(page.getByTestId("setup-rear")).toContainText("SpacersNone");

  // The fitting is an ordinary expense in History; the swap itself is not a History entry.
  await page.goto("/history");
  const timeline = page.getByRole("main");
  await expect(timeline).not.toContainText(/switch|Summer Sport|Winter Grip/i);
  await expect(timeline).toContainText("Expense · Wheels & Tires · €60.00");
});

test("archives a stored set, changes wheels and links an expense to the set", async ({
  page
}, testInfo) => {
  test.setTimeout(120_000);
  await gotoWheelsTires(page);
  // Archive the stored winter set from its detail.
  await page.getByRole("link", { name: "Synthetic Winter Grip, Stored" }).click();
  const detail = page.getByTestId("tire-set-detail");
  await expect(detail.getByTestId("usage-period")).toHaveCount(1);
  await expect(detail).toContainText("97V");
  await detail.getByRole("button", { name: "Archive", exact: true }).click();
  // M6 follow-up: the set is on wheels, so the dialog offers archiving them too (unticked).
  const archiveDialog = page.getByRole("alertdialog");
  const alsoWheels = archiveDialog.getByLabel("Also archive the Synthetic Apex 1 wheels");
  await expect(alsoWheels).not.toBeChecked();
  await screenshot(page, `archive-dialog-${testInfo.project.name}`, false);
  await archiveDialog.getByRole("button", { name: "Archive" }).click();
  await expect(detail.getByTestId("tire-set-status")).toHaveText("Archived", {
    timeout: MUTATION_TIMEOUT
  });
  await detail.getByRole("link", { name: "Back to Wheels & Tires" }).click();
  // Archived sets are collapsed by default and open by keyboard.
  const archived = page.getByTestId("archived-tire-sets");
  await expect(archived).not.toHaveAttribute("open", "");
  const summary = archived.locator("summary");
  await expect(summary).toHaveText("Archived (1)");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(archived.getByTestId("tire-set-row")).toBeVisible();
  // The wheels stay active and name the archived set under Used by.
  await expect(
    page
      .getByRole("table", { name: "Wheels", exact: true })
      .getByTestId("wheel-set-row")
      .filter({ hasText: "Synthetic Apex 1" })
      .getByTestId("wheel-used-by")
  ).toHaveText("Synthetic Winter Grip (archived)");

  // Change wheels on the mounted set: its distance continues on a new period.
  await page.getByRole("link", { name: "Synthetic Summer Sport, On car" }).click();
  await detail.getByRole("button", { name: "Change wheels" }).click();
  const change = dialog(page, "Change wheels");
  await change.getByLabel("New wheels").selectOption({ label: "Synthetic Apex 1" });
  await change.getByLabel("Odometer (km)").fill("65800");
  await change.getByRole("radio", { name: "Exactly" }).check();
  await change.getByRole("button", { name: "Review wheel change" }).click();
  await expect(change).toContainText("The distance on these tires continues.");
  await change.getByRole("button", { name: "Save wheel change" }).click();
  await expect(change).toBeHidden({ timeout: MUTATION_TIMEOUT });
  await expect(detail.getByTestId("usage-period")).toHaveCount(2);
  await expect(detail.getByTestId("tire-set-distance")).toHaveText("600 km");
  await expect(detail.getByTestId("usage-period").first()).toContainText(
    "On Synthetic Apex 1 wheels"
  );
  await expect(detail.getByTestId("usage-period").nth(1)).toContainText(
    "On Synthetic Apex 2 wheels"
  );
  await expect(detail.getByTestId("tire-set-costs")).toContainText("€60.00 (1 expense)");
  await checkWidths(page, testInfo, "tire-set-detail");

  // Link a standalone expense to the set from History's expense form.
  await page.goto("/history");
  await page.getByTestId("page-actions").getByRole("button", { name: "Add expense" }).click();
  const expense = dialog(page, "Add expense");
  await expense.getByLabel("Category").selectOption({ label: "Wheels & Tires" });
  await expense.getByLabel("Amount (EUR)").fill("25");
  await expense.getByLabel("Vendor or description").fill("Synthetic storage");
  await expense.getByRole("button", { name: /More details/ }).click();
  await expense.getByLabel("Tire set").selectOption({ label: "Synthetic Summer Sport" });
  await expense.getByRole("button", { name: "Add expense" }).click();
  await expect(expense).toBeHidden({ timeout: MUTATION_TIMEOUT });
  await gotoWheelsTires(page);
  await page.getByRole("link", { name: "Synthetic Summer Sport, On car" }).click();
  await expect(detail.getByTestId("tire-set-costs")).toContainText("€85.00 (2 expenses)");
  await expect(detail).toContainText("Synthetic storage");

  // Photos accept images only: the picker offers no PDF and the server refuses one.
  const photos = detail.getByRole("region", { name: "Photos of this tire set" });
  await expect(photos.getByTestId("attachment-usage")).toContainText(
    "JPEG, PNG or WebP up to 20 MB"
  );
  const picker = photos.getByLabel("Attach file to this tire set");
  await expect(picker).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");
  await picker.setInputFiles({
    name: "Synthetic tire receipt.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(syntheticPdf("synthetic e2e tire receipt"))
  });
  await expect(photos.getByTestId("attachment-status")).toHaveText(
    "Photos must be images. Attach a JPEG, PNG or WebP file.",
    { timeout: MUTATION_TIMEOUT }
  );
  await expect(photos.getByTestId("attachment")).toHaveCount(0);
});

test("Overview shows the Fuel and Current tire setup cards and the Tire switch quick action", async ({
  page
}, testInfo) => {
  test.setTimeout(90_000);
  await page.goto("/");
  const cards = page.getByTestId("primary-metrics").locator(":scope > section");
  // Odometer, Fuel, Current tire setup and (with a battery value) 12 V battery.
  await expect(cards.nth(2)).toHaveAccessibleName("Current tire setup");
  const tireCard = page.getByRole("region", { name: "Current tire setup" });
  // M6 follow-up: muted labels, values in the primary text colour, as in the setup boxes.
  await expect(tireCard.locator("dt")).toHaveText(["Tires", "Wheels"]);
  await expect(tireCard.getByTestId("overview-tires")).toHaveText("Synthetic Summer Sport");
  await expect(tireCard.getByTestId("overview-wheels")).toHaveText("Synthetic Apex 1");
  const colours = await tireCard.evaluate((card) => ({
    label: getComputedStyle(card.querySelector("dt") as Element).color,
    value: getComputedStyle(card.querySelector("dd") as Element).color
  }));
  expect(colours.label).toBe("rgb(161, 165, 175)");
  expect(colours.value).toBe("rgb(244, 244, 245)");
  // The custom tire icon in the card title and the Wheels & Tires navigation item.
  await expect(tireCard.locator("svg.lucide-tire")).toHaveCount(1);
  const nav =
    testInfo.project.name === "mobile"
      ? null
      : page
          .getByRole("navigation", { name: "Primary" })
          .getByRole("link", { name: "Wheels & Tires" });
  if (nav) await expect(nav.locator("svg.lucide-tire")).toHaveCount(1);
  else {
    await page.getByRole("button", { name: "Open more navigation" }).click();
    const more = page.getByRole("dialog").getByRole("link", { name: "Wheels & Tires" });
    await expect(more.locator("svg.lucide-tire")).toHaveCount(1);
    await expect(more.locator("svg.lucide-tire")).toHaveCSS("color", "rgb(103, 185, 236)");
    await page.keyboard.press("Escape");
  }
  await expect(tireCard).toContainText("600 km on these tires");
  await expect(tireCard.getByRole("img", { name: "Summer" })).toBeVisible();
  await expect(tireCard).not.toContainText("255/35");
  const fuel = page.getByRole("region", { name: "Fuel" });
  await expect(fuel).toContainText(/\d+ L \(≈ \d+ %\)/);
  await expect(fuel).toContainText(/\d[\d,]* km range/);
  await expect(page.getByTestId("primary-metrics")).not.toContainText(" · ");
  await expect(page.getByTestId("overview-secondary")).not.toContainText(" · ");
  await screenshot(page, `overview-${testInfo.project.name}`);
  await checkWidths(page, testInfo, "overview");

  // The Tire switch quick action, opened and closed by keyboard.
  const trigger =
    testInfo.project.name === "mobile"
      ? page.getByRole("button", { name: "Open quick actions" })
      : page.getByRole("button", { name: "Quick actions", exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const menu = dialog(page, "Quick actions");
  const tireSwitch = menu.getByRole("button", { name: /Tire switch/ });
  await expect(tireSwitch).toBeEnabled();
  await tireSwitch.focus();
  await page.keyboard.press("Enter");
  const quick = dialog(page, "Switch tires");
  await expect(quick.getByTestId("switch-current")).toContainText(
    "Synthetic Summer Sport on Synthetic Apex 1 wheels"
  );
  // The only other set is archived, so there is nothing to switch to.
  await expect(quick).toContainText("There is no other tire set to switch to.");
  await expect(quick.getByRole("link", { name: "Add tire set" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(quick).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("archives a stored set together with its wheels in one step", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await gotoWheelsTires(page);
  // A stored set on new wheels of its own.
  await page.getByRole("button", { name: "Add wheels" }).click();
  const addWheels = dialog(page, "Add wheels");
  await addWheels.getByLabel("Brand").fill("Synthetic");
  await addWheels.getByLabel("Model").fill("Apex 3");
  await addWheels.getByRole("button", { name: "Add wheels" }).click();
  await expect(addWheels).toBeHidden({ timeout: MUTATION_TIMEOUT });
  await page.getByTestId("page-actions").getByRole("button", { name: "Add tire set" }).click();
  const addSet = dialog(page, "Add tire set");
  await addSet.getByLabel("Brand").fill("Synthetic");
  await addSet.getByLabel("Model").fill("Spare Grip");
  await fillSize(addSet.getByRole("group", { name: "Size (front and rear)" }), "245", "40", "18");
  await addSet
    .getByRole("combobox", { name: /^Wheels/ })
    .selectOption({ label: "Synthetic Apex 3" });
  await addSet.getByRole("button", { name: "Add tire set" }).click();
  await expect(addSet).toBeHidden({ timeout: MUTATION_TIMEOUT });

  await page.getByRole("link", { name: "Synthetic Spare Grip, Stored" }).click();
  const detail = page.getByTestId("tire-set-detail");
  await detail.getByRole("button", { name: "Archive", exact: true }).click();
  const archiveDialog = page.getByRole("alertdialog");
  const alsoWheels = archiveDialog.getByLabel("Also archive the Synthetic Apex 3 wheels");
  await expect(alsoWheels).not.toBeChecked();
  await alsoWheels.check();
  await archiveDialog.getByRole("button", { name: "Archive" }).click();
  await expect(detail.getByTestId("tire-set-status")).toHaveText("Archived", {
    timeout: MUTATION_TIMEOUT
  });
  await detail.getByRole("link", { name: "Back to Wheels & Tires" }).click();
  // Both were archived: the wheels moved to "Archived wheels" and name the archived set.
  await expect(
    page.getByRole("table", { name: "Wheels", exact: true }).getByText("Synthetic Apex 3")
  ).toHaveCount(0);
  const archivedWheels = page.getByTestId("archived-wheels");
  await archivedWheels.locator("summary").click();
  const row = page
    .getByRole("table", { name: "Archived wheels" })
    .getByTestId("wheel-set-row")
    .filter({ hasText: "Synthetic Apex 3" });
  await expect(row.getByTestId("wheel-used-by")).toHaveText("Synthetic Spare Grip (archived)");
  await expect(row.getByRole("button", { name: "Unarchive" })).toBeVisible();
  // One shared column layout: the archived table's columns line up with the active table's.
  if (testInfo.project.name !== "mobile") {
    const columnXs = (name: string) =>
      page
        .getByRole("table", { name, exact: true })
        .getByRole("columnheader")
        .evaluateAll((elements) =>
          elements.map((element) => {
            const rect = element.getBoundingClientRect();
            return [Math.round(rect.x), Math.round(rect.width)];
          })
        );
    const original = page.viewportSize();
    const widths = testInfo.project.name === "desktop" ? [1440, 1024] : [original?.width ?? 0];
    for (const width of widths) {
      if (original && width !== original.width)
        await page.setViewportSize({ width, height: original.height });
      expect(await columnXs("Archived wheels"), `${width}px`).toEqual(await columnXs("Wheels"));
    }
    if (original) await page.setViewportSize(original);
  }
  await checkWidths(page, testInfo, "wheels-archived");
});

test("refuses forged and cross-tenant tire identifiers through the API", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The API checks run once.");
  await page.goto("/wheels-tires");
  const origin = new URL(page.url()).origin;
  const vehicles = await page.request.get("/api/v1/vehicles");
  const vehicleId = ((await vehicles.json()) as { data: Array<{ id: string }> }).data[0]?.id ?? "";
  const view = await page.request.get(`/api/v1/vehicles/${vehicleId}/wheels-tires`);
  expect(view.status()).toBe(200);
  const own = (await view.json()) as {
    data: { tireSets: Array<{ set: { id: string } }>; openPeriod: { id: string } | null };
  };
  const ownSetId = own.data.tireSets[0]?.set.id ?? "";
  const openPeriodId = own.data.openPeriod?.id ?? null;

  // Another owner signs in in a separate context; their own records are listed for the forged IDs.
  const other = await page
    .context()
    .browser()
    ?.newContext({ baseURL: origin, storageState: { cookies: [], origins: [] } });
  if (!other) throw new Error("No browser context.");
  const otherPage = await other.newPage();
  await signIn(otherPage, accountEmail("m6-other", testInfo));
  const otherVehicles = await otherPage.request.get("/api/v1/vehicles");
  const otherVehicleId =
    ((await otherVehicles.json()) as { data: Array<{ id: string }> }).data[0]?.id ?? "";
  const otherView = await otherPage.request.get(`/api/v1/vehicles/${otherVehicleId}/wheels-tires`);
  const otherSetId =
    ((await otherView.json()) as { data: { tireSets: Array<{ set: { id: string } }> } }).data
      .tireSets[0]?.set.id ?? "";
  await other.close();

  const headers = { origin, "content-type": "application/json" };
  // The other owner's vehicle and set are not found for this owner.
  expect((await page.request.get(`/api/v1/vehicles/${otherVehicleId}/wheels-tires`)).status()).toBe(
    404
  );
  expect((await page.request.get(`/api/v1/vehicles/${otherVehicleId}/tire-sets`)).status()).toBe(
    200
  );
  expect(
    await (await page.request.get(`/api/v1/vehicles/${otherVehicleId}/tire-sets`)).json()
  ).toEqual({ data: [] });
  expect(
    (
      await page.request.post(`/api/v1/vehicles/${vehicleId}/tire-sets/${otherSetId}/archive`, {
        headers
      })
    ).status()
  ).toBe(404);
  expect(
    (
      await page.request.delete(`/api/v1/vehicles/${vehicleId}/tire-sets/${otherSetId}`, {
        headers
      })
    ).status()
  ).toBe(404);
  expect(
    (
      await page.request.post(`/api/v1/vehicles/${vehicleId}/tire-switches`, {
        headers,
        data: {
          targetTireSetId: otherSetId,
          date: "2026-01-01",
          km: null,
          kmPrecision: null,
          expectedOpenPeriodId: openPeriodId,
          fittingCost: null,
          idempotencyKey: crypto.randomUUID()
        }
      })
    ).status()
  ).toBe(404);
  // An expense cannot point at another owner's tire set.
  const forgedExpense = await page.request.post(`/api/v1/vehicles/${vehicleId}/expenses`, {
    headers,
    data: {
      occurredOn: "2026-01-01",
      category: "wheels_tires",
      amountCents: 100,
      description: null,
      eventId: null,
      tireSetId: otherSetId,
      idempotencyKey: crypto.randomUUID()
    }
  });
  expect(forgedExpense.status()).toBe(400);
  expect(((await forgedExpense.json()) as { error: { code: string } }).error.code).toBe(
    "invalid_tire_set"
  );
  // Mutations need the exact Origin; malformed IDs are refused.
  expect(
    (
      await page.request.post(`/api/v1/vehicles/${vehicleId}/tire-sets/${ownSetId}/archive`)
    ).status()
  ).toBe(403);
  expect((await page.request.get(`/api/v1/vehicles/not-a-uuid/wheels-tires`)).status()).toBe(400);
  expect(
    (
      await page.request.get(`/api/v1/vehicles/${vehicleId}/odometer-nearest?date=2026-13-40`)
    ).status()
  ).toBe(400);
  // Anonymous requests are refused.
  const anonymous = await page
    .context()
    .browser()
    ?.newContext({ baseURL: origin, storageState: { cookies: [], origins: [] } });
  if (!anonymous) throw new Error("No browser context.");
  expect((await anonymous.request.get(`/api/v1/vehicles/${vehicleId}/wheels-tires`)).status()).toBe(
    401
  );
  await anonymous.close();
});
