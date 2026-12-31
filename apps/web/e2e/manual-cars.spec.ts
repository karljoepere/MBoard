import { tmpdir } from "node:os";
import { join } from "node:path";

import { syntheticOwnCarPicture, syntheticPng } from "@mboard/integrations/testing";

import { expect, test, type Locator, type Page, type TestInfo } from "./fixtures";
import {
  LONG_FLOW_TIMEOUT,
  accountEmail,
  layoutOf,
  openPage,
  reviewScreenshot,
  signIn,
  waitForInteractive
} from "./helpers";

// Milestone 12i (ADR-033): a car that sends no BMW data. A new account per project
// (`e2e-m12i-<project>`) starts with an empty garage; the tests run in order and build on each
// other: the whole path of §6, one wheel set with two tire sets, and a look at every page. Every
// name, number, code and picture is synthetic.

test.describe.configure({ mode: "serial" });

const MUTATION_TIMEOUT = 30_000;
const MODEL = "Synthetic Touring";
const MIRRORED = "matrix(-1, 0, 0, 1, 0, 0)";

const storageState = join(
  tmpdir(),
  `mboard-e2e-m12i-${process.env.TEST_WORKER_INDEX ?? "main"}.json`
);

/** A calendar day in the past; 12:00 UTC is the same day in Tallinn. */
const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);

function dialog(page: Page, name: string): Locator {
  return page.getByRole("dialog", { name });
}

async function expectNoOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(dimensions.scrollWidth, `${label} overflowed`).toBeLessThanOrEqual(dimensions.clientWidth);
}

/** Runs `check` at another width and returns to the project's own. */
async function atWidth(page: Page, width: number, check: () => Promise<void>) {
  const original = page.viewportSize();
  if (!original) throw new Error("The project has no viewport.");
  await page.setViewportSize({ width, height: original.height });
  await check();
  await page.setViewportSize(original);
}

async function openQuickAction(page: Page, testInfo: TestInfo, name: RegExp) {
  const trigger =
    layoutOf(testInfo) === "mobile"
      ? page.getByRole("button", { name: "Open quick actions" })
      : page.getByRole("button", { name: "Quick actions", exact: true });
  await trigger.click();
  await dialog(page, "Quick actions").getByRole("button", { name }).click();
}

async function fillSize(form: Locator) {
  const size = form.getByRole("group", { name: "Size (front and rear)" });
  await size.getByLabel("Width (mm)").fill("245");
  await size.getByLabel("Aspect ratio").fill("35");
  await size.getByLabel("Rim (in)").fill("19");
}

/**
 * Opens a page right after a save. When the refresh after the save is still loading, leaving stops
 * it, Next then loads the old page again, and WebKit gives up the new navigation for it. Only that
 * interruption is tried once more; every other error counts.
 */
async function goTo(page: Page, url: string): Promise<void> {
  try {
    await page.goto(url);
  } catch (error) {
    if (!String(error).includes("is interrupted by another navigation")) throw error;
    await page.waitForLoadState("load");
    await page.goto(url);
  }
  await waitForInteractive(page);
}

/** The card of one car in My Garage. */
const garageCard = (page: Page, model: string) =>
  page.getByRole("heading", { name: model, exact: true }).locator("xpath=ancestor::section[1]");

/**
 * Opens a row's menu with the button as low as it can be pressed, right above the phone's
 * navigation or the window's edge, and in the middle of the screen. Every corner of the menu must
 * be visible: not cut off, and not under the navigation.
 */
async function expectWholeMenu(page: Page, trigger: Locator) {
  for (const place of ["low", "middle"] as const) {
    await trigger.evaluate((element, where) => {
      const bars = [...document.querySelectorAll("nav")]
        .filter((nav) => getComputedStyle(nav).position === "fixed")
        .map((nav) => nav.getBoundingClientRect())
        .filter(({ height, top }) => height > 0 && top > window.innerHeight / 2);
      const edge = Math.min(window.innerHeight, ...bars.map(({ top }) => top));
      const target = where === "low" ? edge - 4 : edge / 2;
      window.scrollBy({
        top: element.getBoundingClientRect().bottom - target,
        behavior: "instant"
      });
    }, place);
    await trigger.click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toBeFocused();
    const hidden = await menu.evaluate((element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return [
        [left + 6, top + 6],
        [right - 6, top + 6],
        [left + 6, bottom - 6],
        [right - 6, bottom - 6]
      ].filter(([x = 0, y = 0]) => !element.contains(document.elementFromPoint(x, y))).length;
    });
    expect(hidden, `hidden corners of the menu (${place})`).toBe(0);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }
}

test.describe("a car without BMW data", () => {
  test.use({ storageState });

  test.beforeAll(async ({ browser }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    if (!baseURL) throw new Error("The Playwright baseURL is not configured.");
    const context = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] }
    });
    const page = await context.newPage();
    await signIn(page, accountEmail("m12i", testInfo));
    await context.storageState({ path: storageState });
    await context.close();
  });

  test("from an empty garage to a car with its own records", async ({ page }, testInfo) => {
    // One path through seven features in one test, as the owner asked for it.
    test.setTimeout(LONG_FLOW_TIMEOUT * 2);
    const project = testInfo.project.name;

    // The car, typed.
    await goTo(page, "/");
    await page.getByRole("link", { name: "Add your first vehicle" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "My Garage" })).toBeVisible();
    await page.getByRole("button", { name: "Add vehicle", exact: true }).click();
    const add = page.getByRole("form", { name: "New vehicle" });
    await add.locator('input[name="model"]').fill(MODEL);
    await add.locator('select[name="fuelType"]').selectOption("gasoline");
    await add.locator('input[name="acquiredOn"]').fill(day(400));
    await add.locator('input[name="acquisitionKm"]').fill("182000");
    await add.locator('input[name="acquisitionPriceEur"]').fill("7500");
    await page.getByRole("button", { name: "Save new vehicle" }).click();
    await expect(page.getByRole("heading", { name: MODEL })).toBeVisible({
      timeout: MUTATION_TIMEOUT
    });

    // The first reading, from the Overview's own button.
    await goTo(page, "/");
    const card = page.getByTestId("primary-metrics").getByRole("region", { name: "Odometer" });
    const addOdometer = card.getByRole("button", { name: "Add odometer" });
    await addOdometer.click();
    const record = dialog(page, "Record odometer");
    await record.getByLabel("Kilometres").fill("190000");
    await record.getByLabel("Measured at").fill(`${day(45)}T12:00`);
    await record.getByRole("button", { name: "Save reading" }).click();
    await expect(record).toContainText("Reading recorded.");
    await page.keyboard.press("Escape");
    await expect(record).toBeHidden();
    const update = card.getByRole("button", { name: "Update odometer" });
    await expect(update).toBeFocused();
    await expect(card).toContainText("190,000 km");
    // More than 30 days old: one quiet line.
    await expect(card).toContainText(
      "Over 30 days old. Schedules by distance need a current reading."
    );
    const touch = await update.boundingBox();
    expect(touch?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(touch?.height ?? 0).toBeGreaterThanOrEqual(44);
    await reviewScreenshot(page, `m12i-overview-old-reading-${project}`);

    // A schedule, then an older service by a previous owner, which carries no costs.
    await goTo(page, "/maintenance");
    await page.getByRole("button", { name: "Create the first schedule" }).click();
    const schedule = dialog(page, "Add maintenance schedule");
    await schedule.getByLabel("Maintenance type").selectOption({ label: "Engine oil and filter" });
    await schedule.getByLabel("Every (km)").fill("10000");
    await schedule.getByLabel("Last done at (km)").fill("185000");
    await schedule.getByRole("button", { name: "Create schedule" }).click();
    await expect(schedule).toBeHidden({ timeout: MUTATION_TIMEOUT });
    await expect(page.getByTestId("schedule")).toContainText("Next at 195,000 km");
    await page.getByRole("button", { name: "Log maintenance", exact: true }).click();
    const log = dialog(page, "Log maintenance");
    await log.getByLabel("Date", { exact: true }).fill(day(900));
    await log.getByLabel("Odometer (km)").fill("160000");
    await log.getByRole("button", { name: /^More details/ }).click();
    await log.getByLabel("Done by a previous owner").check();
    await log.getByLabel("Work item 1 description").fill("Synthetic timing chain check");
    await log.getByRole("button", { name: "Review" }).click();
    await log.getByRole("button", { name: "Save maintenance" }).click();
    await expect(log).toBeHidden({ timeout: MUTATION_TIMEOUT });

    // A refuel with the odometer: a typing mistake is asked about, and nothing is saved until then.
    await goTo(page, "/fuel-consumption");
    await page.getByRole("button", { name: "Add refuel" }).click();
    const refuel = dialog(page, "Add refuel");
    await refuel.getByLabel("Chain").selectOption("neste");
    await refuel.getByLabel("Location").fill("Synthetic Harbour");
    await refuel.getByLabel("Litres").fill("50");
    await refuel.getByLabel("Total paid (EUR)").fill("85");
    const odometer = refuel.getByLabel("Odometer (km), optional");
    await expect(refuel).toContainText("Also updates the car's odometer.");
    await odometer.fill("1905000");
    await refuel.getByLabel("Date and time").fill(`${day(2)}T12:00`);
    await expectNoOverflow(page, "refuel form");
    await reviewScreenshot(page, `m12i-refuel-manual-${project}`, { fullPage: false });
    await atWidth(page, 320, () => expectNoOverflow(page, "refuel form at 320 px"));
    await refuel.getByRole("button", { name: "Save refuel" }).click();
    const question = refuel.getByTestId("odometer-jump");
    await expect(question).toContainText("more than the last reading. Save anyway?");
    await question.getByRole("button", { name: "Back to edit" }).click();
    await odometer.fill("190500");
    await refuel.getByRole("button", { name: "Save refuel" }).click();
    await expect(refuel).toBeHidden({ timeout: MUTATION_TIMEOUT });
    await expect(page.getByTestId("refuel-row")).toHaveCount(1);
    await expect(page.getByTestId("refuel-row")).not.toContainText("190,500");
    // Editing one doesn't offer the field.
    await page.getByRole("button", { name: /^Edit refuel / }).click();
    const edit = dialog(page, "Edit refuel");
    await expect(edit.getByLabel("Litres")).toBeVisible();
    await expect(edit.getByLabel(/odometer/i)).toHaveCount(0);
    await page.keyboard.press("Escape");

    // A value that doesn't fit is set aside; the refuel is saved, and the form says both.
    await page.getByRole("button", { name: "Add refuel" }).click();
    await refuel.getByLabel("Litres").fill("40");
    await refuel.getByLabel("Total paid (EUR)").fill("70");
    await odometer.fill("189000");
    await refuel.getByLabel("Date and time").fill(`${day(1)}T12:00`);
    await refuel.getByRole("button", { name: "Save refuel" }).click();
    await expect(refuel).toContainText(
      "Refuel recorded. The odometer reading conflicts with others, so it's set aside for review in My Garage."
    );
    await refuel.getByRole("button", { name: "Done" }).click();
    await expect(refuel).toBeHidden();
    await expect(page.getByTestId("refuel-row")).toHaveCount(2);

    // The Overview has the new kilometres and no old-reading line, and no card is taller for it.
    await goTo(page, "/");
    await expect(card).toContainText("190,500 km");
    await expect(card).not.toContainText("Over 30 days old");
    if (layoutOf(testInfo) === "desktop")
      await atWidth(page, 1280, async () => {
        const heights = await card.evaluate((element) => ({
          natural: (() => {
            const align = element.style.alignSelf;
            element.style.alignSelf = "start";
            const height = element.getBoundingClientRect().height;
            element.style.alignSelf = align;
            return height;
          })(),
          neighbours: Array.from(element.parentElement?.children ?? [])
            .filter((other) => other !== element)
            .map((other) => other.getBoundingClientRect().height)
        }));
        expect(heights.neighbours.length).toBeGreaterThan(0);
        expect(heights.natural).toBeLessThanOrEqual(Math.max(...heights.neighbours) + 1);
      });
    await atWidth(page, 320, () => expectNoOverflow(page, "Overview at 320 px"));
    await reviewScreenshot(page, `m12i-overview-card-${project}`);

    // Several option codes from a list with names in two languages.
    await goTo(page, "/factory-specification");
    await expect(page.getByTestId("factory-empty")).toContainText("No factory data yet.");
    await expect(page.getByRole("button", { name: "Import BMW archive (XML)" })).toHaveCount(0);
    await expect(page.getByTestId("import-archive-line")).toContainText(
      "Have a BMW CarData archive? Import it"
    );
    await page.getByRole("button", { name: "Add several" }).click();
    const list = dialog(page, "Add several options");
    await list
      .getByLabel("Option codes")
      .fill(
        "210 210 Dynamic Stability Control (dsc) Dynamische Stabilitäts-Control\n" +
          "0520 Fog lights Nebelscheinwerfer; 522, ZZ77 Synthetic pack\tZZ78"
      );
    await atWidth(page, 320, () => expectNoOverflow(page, "paste dialog at 320 px"));
    await list.getByRole("button", { name: "Check codes" }).click();
    await expect(list.getByTestId("option-list-known")).toContainText(
      "Dynamic Stability Control (DSC)"
    );
    await list.getByLabel("Name of ZZ77").fill("Synthetic pack");
    await list.getByRole("button", { name: "Leave out ZZ78" }).click();
    await reviewScreenshot(page, `m12i-paste-dialog-${project}`, { fullPage: false });
    await atWidth(page, 320, () => expectNoOverflow(page, "checked list at 320 px"));
    await list.getByRole("button", { name: "Add 4 options" }).click();
    await expect(list).toBeHidden({ timeout: MUTATION_TIMEOUT });
    await expect(page.getByTestId("option-codes")).toContainText("Option codes (4)");
    // The same list again: everything is there already but the code that was left out.
    await page.getByRole("button", { name: "Add several" }).click();
    await list.getByLabel("Option codes").fill("210 520 522 ZZ77");
    await list.getByRole("button", { name: "Check codes" }).click();
    await expect(list.getByTestId("option-list-listed")).toContainText("0210");
    await expect(list.getByRole("button", { name: "Nothing to add" })).toBeDisabled();
    await page.keyboard.press("Escape");

    // An own picture: one without transparency is refused; the car's plate stays readable.
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const details = dialog(page, "Edit factory specification");
    const picture = details.getByTestId("edit-picture");
    await expect(picture).toContainText(
      "PNG or WebP with a transparent background, the car's nose pointing left."
    );
    await expect(picture).toContainText(
      "Sharing links show this picture too. Hide the plate if others shouldn't see it."
    );
    const file = picture.getByTestId("picture-file");
    await file.setInputFiles({
      name: "opaque.png",
      mimeType: "image/png",
      buffer: Buffer.from(await syntheticPng(300, 200))
    });
    await expect(picture).toContainText(
      "This picture has no transparent background, so it can't be used here."
    );
    await file.setInputFiles({
      name: "car.png",
      mimeType: "image/png",
      buffer: Buffer.from(await syntheticOwnCarPicture())
    });
    await expect(picture).toContainText("Picture saved.", { timeout: MUTATION_TIMEOUT });
    await expect(picture.getByRole("button", { name: "Remove your picture" })).toBeVisible();
    await reviewScreenshot(page, `m12i-own-picture-form-${project}`, { fullPage: false });
    await page.keyboard.press("Escape");
    await expect(details).toBeHidden();

    // Unmirrored and named as the owner's in every view.
    const own = `Your picture of the ${MODEL}`;
    const expectOwn = async (image: Locator) => {
      await expect(image).toBeVisible();
      await expect
        .poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0);
      expect(await image.evaluate((element) => getComputedStyle(element).transform)).not.toBe(
        MIRRORED
      );
    };
    await expectOwn(page.getByTestId("factory-image"));
    await expect(page.getByTestId("factory-image")).toHaveAttribute("alt", own);
    await goTo(page, "/");
    await expectOwn(page.getByTestId("hero-image"));
    await expect(page.getByTestId("hero-image")).toHaveAttribute("alt", own);
    await reviewScreenshot(page, `m12i-hero-own-picture-${project}`);
    await goTo(page, "/settings/garage");
    await expectOwn(page.locator('main img[src*="/attachments/"]').first());
  });

  test("one wheel set with two tire sets changes tires each season", async ({ page }, testInfo) => {
    test.setTimeout(LONG_FLOW_TIMEOUT * 2);
    const project = testInfo.project.name;
    await goTo(page, "/wheels-tires");
    await page.getByRole("button", { name: "Add wheels" }).click();
    const wheels = dialog(page, "Add wheels");
    await wheels.getByLabel("Brand").fill("Synthetic");
    await wheels.getByLabel("Model").fill("Style 1");
    await wheels.getByLabel("Diameter (in)").fill("18");
    await wheels.getByRole("button", { name: "Add wheels" }).click();
    await expect(wheels).toBeHidden({ timeout: MUTATION_TIMEOUT });

    // The first set goes on the car with the wheels, the second onto the same wheels.
    const actions = page.getByTestId("page-actions");
    const addSet = dialog(page, "Add tire set");
    const chooseWheels = addSet.getByRole("combobox", { name: /^Wheels/ });
    await actions.getByRole("button", { name: "Add tire set" }).click();
    await addSet.getByLabel("Brand").fill("Synthetic");
    await addSet.getByLabel("Model").fill("Summer");
    await fillSize(addSet);
    await chooseWheels.selectOption({ label: "Synthetic Style 1" });
    await addSet.getByRole("radio", { name: "Yes" }).check();
    await addSet.getByLabel("On the car since").fill(day(300));
    await addSet.getByLabel("Odometer (km)").fill("184000");
    await addSet.getByRole("button", { name: "Review and mount" }).click();
    await addSet.getByRole("button", { name: "Save and mount" }).click();
    await expect(addSet).toBeHidden({ timeout: MUTATION_TIMEOUT });
    const current = page.getByTestId("setup-front");
    await expect(current).toContainText("Synthetic Summer");

    await actions.getByRole("button", { name: "Add tire set" }).click();
    await addSet.getByLabel("Brand").fill("Synthetic");
    await addSet.getByLabel("Model").fill("Winter");
    await addSet.getByLabel("Type").selectOption({ label: "Winter – friction" });
    await fillSize(addSet);
    await chooseWheels.selectOption({
      label: "Synthetic Style 1 (on Synthetic Summer, on the car)"
    });
    // Stored tires can't have the wheels that are on the car; tires that go on now can.
    await expect(addSet.getByRole("alert")).toContainText(
      "These wheels are on the car with Synthetic Summer."
    );
    await addSet.getByRole("radio", { name: "Yes" }).check();
    await expect(addSet.getByRole("alert")).toHaveCount(0);
    await expect(addSet.getByTestId("fits-car-wheels")).toHaveText(
      "Synthetic Summer comes off these wheels and becomes Not mounted on wheels."
    );
    // The rim size warning stays: these are 19-inch tires on 18-inch wheels.
    await expect(addSet.getByTestId("rim-mismatch")).toBeVisible();
    await addSet.getByLabel("On the car since").fill(day(200));
    await addSet.getByLabel("Odometer (km)").fill("186000");
    await addSet.getByRole("button", { name: "Review and mount" }).click();
    await expect(addSet).toContainText(
      "Fits Synthetic Winter onto the Synthetic Style 1 wheels; Synthetic Summer becomes Not mounted on wheels."
    );
    await reviewScreenshot(page, `m12i-add-onto-car-wheels-${project}`, { fullPage: false });
    await addSet.getByRole("button", { name: "Save and mount" }).click();
    await expect(addSet).toBeHidden({ timeout: MUTATION_TIMEOUT });
    await expect(current).toContainText("Synthetic Winter");
    const rows = page.getByTestId("tire-set-row");
    await expect(rows.filter({ hasText: "Synthetic Summer" })).toContainText(
      "Not mounted on wheels"
    );

    // Back in spring from Wheels & Tires, and again in autumn from Quick actions.
    const change = dialog(page, "Switch tires");
    const review = change.getByTestId("switch-review");
    await actions.getByRole("button", { name: "Switch tires" }).click();
    const summer = change.getByRole("radio", { name: /Synthetic Summer/ });
    await expect(summer).toBeEnabled();
    await expect(summer).toBeChecked();
    await expect(change).toContainText(
      "Goes onto the Synthetic Style 1 wheels that are on the car"
    );
    await expect(change.getByTestId("rim-mismatch")).toBeVisible();
    await change.getByLabel("Date").fill(day(100));
    await change.getByLabel("Odometer (km)").fill("188000");
    await change.getByLabel("Amount (EUR)").fill("60");
    await change.getByRole("button", { name: "Review switch" }).click();
    await expect(review).toContainText("Removes Synthetic Winter");
    await expect(review).toContainText(
      "Fits Synthetic Summer onto the Synthetic Style 1 wheels; Synthetic Winter becomes Not mounted on wheels."
    );
    await expect(review).toContainText("Records a Wheels & Tires expense of €60.00");
    await reviewScreenshot(page, `m12i-switch-review-${project}`, { fullPage: false });
    await atWidth(page, 320, () => expectNoOverflow(page, "switch review at 320 px"));
    await change.getByRole("button", { name: "Save tire switch" }).click();
    await expect(change).toBeHidden({ timeout: MUTATION_TIMEOUT });
    await expect(current).toContainText("Synthetic Summer");
    await expect(rows.filter({ hasText: "Synthetic Winter" })).toContainText(
      "Not mounted on wheels"
    );

    await goTo(page, "/");
    await openQuickAction(page, testInfo, /Tire switch/);
    await expect(change.getByRole("radio", { name: /Synthetic Winter/ })).toBeChecked({
      timeout: MUTATION_TIMEOUT
    });
    await change.getByLabel("Date").fill(day(1));
    await change.getByLabel("Odometer (km)").fill("190500");
    await change.getByRole("button", { name: "Review switch" }).click();
    await change.getByRole("button", { name: "Save tire switch" }).click();
    await expect(change).toBeHidden({ timeout: MUTATION_TIMEOUT });
    await goTo(page, "/wheels-tires");
    await expect(current).toContainText("Synthetic Winter");
    await expect(page.getByTestId("wheel-set-row")).toContainText("Synthetic Winter");
  });

  test("no page speaks of BMW data, is a wall of Unknown, or leads nowhere", async ({
    page
  }, testInfo) => {
    test.setTimeout(LONG_FLOW_TIMEOUT * 2);
    const pages = [
      "/",
      "/maintenance",
      "/history",
      "/fuel-consumption",
      "/statistics-expenses",
      "/wheels-tires",
      "/modifications",
      "/factory-specification",
      "/gallery",
      "/settings",
      "/settings/account",
      "/settings/garage",
      "/settings/data",
      "/settings/sharing"
    ];
    const targets = new Set<string>();
    for (const path of pages) {
      await goTo(page, path);
      const main = page.getByRole("main");
      const text = await main.innerText();
      // The places that may name BMW: the archive line, the BMW settings entry, a fact's label.
      const lines = text
        .split("\n")
        .filter(
          (line) => /BMW|CarData/.test(line) && !ALLOWED_BMW_LINES.some((ok) => ok.test(line))
        );
      expect(lines, `${path} names BMW`).toEqual([]);
      expect(text.match(/\bUnknown\b/g)?.length ?? 0, `${path} says Unknown`).toBeLessThan(3);
      await expectNoOverflow(page, path);
      await reviewScreenshot(
        page,
        `m12i-page-${path.slice(1).replaceAll("/", "-") || "overview"}-${testInfo.project.name}`
      );
      for (const href of await main
        .locator('a[href^="/"]')
        .evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? "")))
        targets.add(href);
    }
    for (const target of targets) {
      if (target.startsWith("/api/")) continue;
      const response = await page.request.get(target);
      expect(response.status(), target).toBe(200);
    }
    // The way to BMW data stays, and the BMW reminder waits until there is a connection.
    await goTo(page, "/settings/bmw");
    await expect(page.getByRole("button", { name: "Connect synthetic mock" })).toBeVisible();
    await goTo(page, "/settings/account");
    const reminders = page.getByTestId("reminders-card");
    await expect(reminders.getByRole("switch")).toHaveCount(2);
    await expect(reminders).not.toContainText("BMW");
  });

  test("a reading is marked as wrong and restored through its row's menu", async ({
    page
  }, testInfo) => {
    test.setTimeout(LONG_FLOW_TIMEOUT);
    const project = testInfo.project.name;
    await goTo(page, "/settings/garage");
    const card = garageCard(page, MODEL);
    const history = card.getByTestId("odometer-history");
    const rows = history.getByRole("listitem");
    const row = rows.filter({ hasText: "190,500 km" });
    const actions = row.getByRole("button");
    const menu = page.getByRole("menu");
    const status = page.locator("#garage-status");
    await expect(actions).toHaveAccessibleName(
      /^Actions for 190,500 km, \d{1,2} \w+ \d{4}, \d{2}:\d{2}$/
    );
    const size = await actions.boundingBox();
    expect(Math.min(size?.width ?? 0, size?.height ?? 0)).toBeGreaterThanOrEqual(44);
    // Nothing in the list says that a reading is wrong before one is.
    await expect(history).not.toContainText(/wrong|delete/i);

    // With the mouse or a finger. A press outside closes the menu and changes nothing.
    await actions.click();
    await expect(page.getByRole("menuitem")).toHaveText(["Mark as wrong"]);
    await reviewScreenshot(page, `m12i-reading-menu-${project}`, { fullPage: false });
    await card.getByRole("heading", { name: "Odometer history" }).click();
    await expect(menu).toHaveCount(0);
    await actions.click();
    await page.getByRole("menuitem", { name: "Mark as wrong" }).click();
    const mark = page.getByRole("alertdialog", { name: "Mark this reading as wrong?" });
    await mark.getByRole("button", { name: "Cancel" }).click();
    await expect(mark).toBeHidden();
    await expect(actions).toBeFocused();
    await actions.click();
    await page.getByRole("menuitem", { name: "Mark as wrong" }).click();
    await mark.getByRole("button", { name: "Mark as wrong" }).click();
    await expect(mark).toBeHidden({ timeout: MUTATION_TIMEOUT });
    await expect(status).toContainText("Reading marked as wrong.");
    await expect(row).toContainText(/Marked as wrong on/);
    await expect(rows.filter({ hasText: "Marked as wrong" })).toHaveCount(1);
    await expect(actions).toBeFocused();
    await reviewScreenshot(page, `m12i-reading-marked-${project}`, { fullPage: false });

    // With the keyboard only: Escape gives the focus back, then the reading is restored.
    const restore = page.getByRole("alertdialog", { name: "Restore this reading?" });
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: "Restore" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(actions).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Restore" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(restore.getByRole("button", { name: "Restore reading" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(restore).toBeHidden({ timeout: MUTATION_TIMEOUT });
    await expect(status).toContainText("Reading restored.");
    await expect(row).not.toContainText("Marked as wrong");
    await expect(actions).toBeFocused();
    // And marked and restored again, still without the mouse.
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: "Mark as wrong" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(mark.getByRole("button", { name: "Mark as wrong" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(row).toContainText(/Marked as wrong on/, { timeout: MUTATION_TIMEOUT });
    await expect(mark).toBeHidden();
    await expect(actions).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(restore.getByRole("button", { name: "Restore reading" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(row).not.toContainText("Marked as wrong", { timeout: MUTATION_TIMEOUT });

    // The menu is whole in the last row, wherever the row stands.
    await expectWholeMenu(page, rows.last().getByRole("button"));
    await atWidth(page, 320, async () => {
      await expectWholeMenu(page, rows.last().getByRole("button"));
      await expectWholeMenu(page, rows.first().getByRole("button"));
      await expectNoOverflow(page, "odometer history at 320 px");
    });
  });

  test("the menu of a single reading is whole, and an archived car has none", async ({
    page
  }, testInfo) => {
    await goTo(page, "/settings/garage");
    const origin = new URL(page.url()).origin;
    const model = "Synthetic Archive";
    const created = await page.request.post("/api/v1/vehicles", {
      headers: { origin },
      data: {
        model,
        registrationNumber: null,
        vin: null,
        chassis: null,
        modelYear: null,
        engine: null,
        fuelType: null,
        preferredFuelGrade: null,
        fuelTankLiters: null,
        acquiredOn: null,
        acquisitionKm: null,
        acquisitionPriceEurCents: null
      }
    });
    expect(created.status()).toBe(201);
    const { data: car } = (await created.json()) as { data: { id: string } };
    const reading = await page.request.post(`/api/v1/vehicles/${car.id}/odometer-readings`, {
      headers: { origin },
      data: { km: 1000, measuredAt: `${day(3)}T12:00:00.000Z` }
    });
    expect(reading.status()).toBe(201);
    await goTo(page, "/settings/garage");
    const history = garageCard(page, model).getByTestId("odometer-history");
    await expect(history.getByRole("listitem")).toHaveCount(1);
    await expectWholeMenu(page, history.getByRole("button"));
    await atWidth(page, 320, async () => {
      await expectWholeMenu(page, history.getByRole("button"));
      await expectNoOverflow(page, "one reading at 320 px");
      await reviewScreenshot(page, `m12i-one-reading-320-${testInfo.project.name}`, {
        fullPage: false
      });
    });

    const archived = await page.request.post(`/api/v1/vehicles/${car.id}/archive`, {
      headers: { origin }
    });
    expect(archived.ok()).toBe(true);
    await goTo(page, "/settings/garage");
    await expect(history.getByRole("listitem")).toContainText("1,000 km");
    await expect(history.getByRole("button")).toHaveCount(0);
  });
});

/** Lines of a manual car's pages that may name BMW, because they are true for it. */
const ALLOWED_BMW_LINES = [
  // With the link's ending for screen readers: WebKit puts it on the same line, Chromium below.
  /^Have a BMW CarData archive\? Import it( \(BMW CarData archive\))?$/,
  /^\(BMW CarData archive\)$/,
  /^BMW CarData$/,
  /^Not connected/
];

test("a connected car's refuel form has no odometer field", async ({ page }, testInfo) => {
  // The mock car above has no fuel type, so it records no refuels; the seeded petrol car does.
  await signIn(page, accountEmail("m7", testInfo));
  await openQuickAction(page, testInfo, /Add refuel/);
  const refuel = dialog(page, "Add refuel");
  await expect(refuel.getByLabel("Litres")).toBeVisible({ timeout: MUTATION_TIMEOUT });
  await expect(refuel.getByLabel(/odometer/i)).toHaveCount(0);
  await expect(refuel).not.toContainText(/odometer/i);
  await reviewScreenshot(page, `m12i-refuel-connected-${testInfo.project.name}`, {
    fullPage: false
  });
});

test("a connected car sees none of it", async ({ page }, testInfo) => {
  test.skip(/webkit/.test(testInfo.project.name), "The mock car has no WebKit account.");
  await signIn(page, accountEmail("overview-mock", testInfo));
  await expect(page.getByTestId("mock-label")).toHaveText("Synthetic mock");
  const card = page.getByTestId("primary-metrics").getByRole("region", { name: "Odometer" });
  await expect(card).toBeVisible();
  await expect(card.getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText("Over 30 days old");
  await openPage(page, "/factory-specification");
  await expect(page.getByRole("button", { name: "Import BMW archive (XML)" })).toHaveCount(1);
  await expect(page.getByTestId("import-archive-line")).toHaveCount(0);
  await openPage(page, "/settings/account");
  await expect(page.getByTestId("reminders-card").getByRole("switch")).toHaveCount(3);
});
