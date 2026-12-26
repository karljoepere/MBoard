import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  syntheticCarDataArchive,
  syntheticPaddedVehiclePng,
  syntheticPdf
} from "@mboard/integrations/testing";
import { expect, test, type Locator, type Page, type TestInfo } from "./fixtures";

import { accountEmail, expectFlowingColumns, openPage, reviewScreenshot, signIn } from "./helpers";

// Milestone 10a: the Factory Specification page and the Overview hero image (ADR-022). One
// synthetic account per project (`e2e-m10a-<project>`, desktop and mobile) owns an M2 Competition
// with the synthetic archive VIN and no factory data (see `seedFactoryFixtures`); the tests run in
// order and build on each other. The archive is generated: synthetic VIN, catalogue codes mixed
// with invented ones (ZZ01, ZZ02) and a generated 1000 × 600 PNG whose car-like silhouette sits in
// large transparent margins, as in BMW's archive image (trimmed at import, M10a follow-up).

test.describe.configure({ mode: "serial" });

const MUTATION_TIMEOUT = 30_000;
const MIRRORED = "matrix(-1, 0, 0, 1, 0, 0)";

const storageState = join(
  tmpdir(),
  `mboard-e2e-m10a-${process.env.TEST_WORKER_INDEX ?? "main"}.json`
);
test.use({ storageState });

test.beforeAll(async ({ browser }, testInfo) => {
  if (testInfo.project.name === "tablet") return;
  const baseURL = testInfo.project.use.baseURL;
  if (!baseURL) throw new Error("The Playwright baseURL is not configured.");
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await signIn(page, accountEmail("m10a", testInfo));
  await context.storageState({ path: storageState });
  await context.close();
});

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name === "tablet", "M10a flows run on desktop and mobile.");
});

function dialog(page: Page, name: string): Locator {
  return page.getByRole("dialog", { name });
}

async function gotoFactory(page: Page) {
  await openPage(page, "/factory-specification");
  await expect(
    page.getByRole("heading", { level: 1, name: "Factory Specification" })
  ).toBeVisible();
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
  await reviewScreenshot(page, `m10a-${label}-${testInfo.project.name}`);
  const original = page.viewportSize();
  const extra = testInfo.project.name === "desktop" ? 1024 : 320;
  if (original) {
    await page.setViewportSize({ width: extra, height: original.height });
    await expectNoHorizontalOverflow(page, `${extra}px ${label}`);
    await reviewScreenshot(page, `m10a-${label}-${extra}`);
    await page.setViewportSize(original);
  }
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

async function archiveFile() {
  return {
    name: "BMW-CarData-KeyList_WBSYNTH0000000001_07-12-2026.xml",
    mimeType: "text/xml",
    buffer: Buffer.from(await syntheticCarDataArchive({ image: await syntheticPaddedVehiclePng() }))
  };
}

type Rect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

function rect(left: number, top: number, width: number, height: number): Rect {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

/** The painted area of an `object-fit: contain` image (its box for an `h-auto` image). */
async function renderedImage(image: Locator): Promise<Rect> {
  const box = await image.evaluate((element) => {
    const img = element as HTMLImageElement;
    const r = img.getBoundingClientRect();
    const scale = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
    const width = img.naturalWidth * scale;
    const height = img.naturalHeight * scale;
    return {
      left: r.left + (r.width - width) / 2,
      top: r.top + (r.height - height) / 2,
      width,
      height
    };
  });
  return rect(box.left, box.top, box.width, box.height);
}

async function boxOf(locator: Locator): Promise<Rect> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("Element not rendered.");
  return rect(box.x, box.y, box.width, box.height);
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/**
 * The left edge of the skewed stripes (`skewX(-20deg)` about their centre) at the lowest y of a
 * range, where it reaches furthest left: x(y) = AABB left + tan · (AABB bottom − y), with the tan
 * taken from the transformed and untransformed widths.
 */
async function stripesLeftEdge(stripes: Locator, y: number): Promise<number> {
  return stripes.evaluate((element, atY) => {
    const html = element as HTMLElement;
    const r = html.getBoundingClientRect();
    const tan = (r.width - html.offsetWidth) / html.offsetHeight;
    return r.left + tan * (r.bottom - atY);
  }, y);
}

/** Card padding: 24 px from 640 px, 16 px below. */
function cardPadding(width: number): number {
  return width >= 640 ? 24 : 16;
}

/** How the car sits beside the text, derived from the measured free space (see `heroGeometry`). */
type HeroPlacement = "split" | "floor" | "shrunk";

type HeroGeometry = {
  width: number;
  card: Rect;
  text: Rect;
  image: Rect;
  /** Beside the text: the space either side of the car within the free space, and its case. */
  side: { left: number; right: number; placement: HeroPlacement } | null;
};

type HeroIds = {
  card: string;
  text: string;
  image: string;
  /** Kept clear at the right of the card's content box (the Overview's 7 rem stripe zone). */
  clearRight: number;
  /** The image's height cap beside the text (`h-[min(100%,cap)]`): 176 Overview, 160 Factory. */
  heightCap: number;
};

/** The hero's side-by-side breakpoint: a 40 rem card content width (container query). */
const HERO_CONTAINER_BREAKPOINT = 640;
/** The gap between the text and the image's free space (`gap-6`). */
const HERO_TEXT_GAP = 24;
/** The minimum right gap (`min-w-4`). */
const HERO_MIN_RIGHT_GAP = 16;

/**
 * Resizes the viewport to `width` (the caller restores it), then measures a hero card and checks
 * the layout rules. Every expectation is derived from measured values (card, text, the image's
 * aspect ratio), not from the viewport width, because font metrics differ between platforms.
 */
async function heroGeometry(page: Page, width: number, ids: HeroIds): Promise<HeroGeometry> {
  await page.setViewportSize({ width, height: page.viewportSize()?.height ?? 900 });
  const image = page.getByTestId(ids.image);
  await expect
    .poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await expectNoHorizontalOverflow(page, `${width}px ${ids.card}`);
  const geometry: HeroGeometry = {
    width,
    card: await boxOf(page.getByTestId(ids.card)),
    text: await boxOf(page.getByTestId(ids.text)),
    image: await renderedImage(image),
    side: null
  };
  const label = `${width}px ${ids.card}`;
  // The car never overlaps the text and stays inside the card.
  expect(overlaps(geometry.image, geometry.text), `${label} car over text`).toBe(false);
  expect(geometry.image.left).toBeGreaterThanOrEqual(geometry.card.left);
  expect(geometry.image.right).toBeLessThanOrEqual(geometry.card.right);
  expect(geometry.image.top).toBeGreaterThanOrEqual(geometry.card.top);
  expect(geometry.image.bottom).toBeLessThanOrEqual(geometry.card.bottom);
  const padding = cardPadding(width);
  // The card's content box (1 px border each side), which the container query measures.
  const content = {
    width: geometry.card.width - 2 - 2 * padding,
    height: geometry.card.height - 2 - 2 * padding
  };
  if (content.width < HERO_CONTAINER_BREAKPOINT) {
    // Stacked (phones and narrow cards): above the text, centred, 88 % of the inner width
    // (at most 28 rem on wider stacked cards).
    expect(geometry.image.bottom, `${label} stacked`).toBeLessThanOrEqual(geometry.text.top + 1);
    const expected = Math.min((geometry.card.width - 2 * padding) * 0.88, 448);
    expect(Math.abs(geometry.image.width - expected)).toBeLessThan(2);
    const centre = geometry.card.left + geometry.card.width / 2;
    expect(Math.abs(geometry.image.left + geometry.image.width / 2 - centre)).toBeLessThan(2);
    return geometry;
  }
  // Beside the text, vertically centred, and the text alone sets the card height.
  expect(geometry.image.left, `${label} beside the text`).toBeGreaterThan(geometry.text.right);
  const middle = (geometry.card.top + geometry.card.bottom) / 2;
  expect(Math.abs(geometry.image.top + geometry.image.height / 2 - middle)).toBeLessThan(2);
  // Padding plus the 1 px border on each side, with 1 px of rounding.
  expect(geometry.card.height).toBeLessThanOrEqual(geometry.text.height + 2 * padding + 3);
  expect(geometry.image.height, `${label} height cap`).toBeLessThanOrEqual(ids.heightCap + 0.5);
  // The free space runs from the text (plus the 24 px gap) to the stripe zone (Overview) or the
  // card's inner right edge (Factory). The image box reaches 20 px into the padding above and
  // below (`-my-5`), so the full height is min(that box, the cap), and the full-height car is as
  // wide as that height times its measured aspect ratio.
  const freeLeft = geometry.text.right + HERO_TEXT_GAP;
  const freeRight = geometry.card.right - 1 - padding - ids.clearRight;
  const free = freeRight - freeLeft;
  const fullHeight = Math.min(ids.heightCap, content.height + 40);
  const fullWidth = fullHeight * (geometry.image.width / geometry.image.height);
  const spare = free - fullWidth;
  const gaps = { left: geometry.image.left - freeLeft, right: freeRight - geometry.image.right };
  expect(gaps.right, `${label} right gap`).toBeGreaterThanOrEqual(HERO_MIN_RIGHT_GAP - 0.5);
  expect(gaps.left, `${label} left gap`).toBeGreaterThanOrEqual(-0.5);
  let placement: HeroPlacement;
  if (spare >= 4 * HERO_MIN_RIGHT_GAP) {
    // Room for the full-height car and a 3:1 split with at least 16 px on the right.
    placement = "split";
    expect(Math.abs(geometry.image.height - fullHeight), `${label} full height`).toBeLessThan(0.5);
    expect(Math.abs(gaps.left - 3 * gaps.right), `${label} 3:1 split`).toBeLessThan(2);
  } else {
    // Too tight for a 3:1 split: the right gap holds at 16 px.
    expect(Math.abs(gaps.right - HERO_MIN_RIGHT_GAP), `${label} 16 px right gap`).toBeLessThan(0.5);
    if (spare >= HERO_MIN_RIGHT_GAP) {
      // The full-height car still fits: it keeps its size and the left gap takes the rest.
      placement = "floor";
      expect(Math.abs(geometry.image.height - fullHeight), `${label} full height`).toBeLessThan(
        0.5
      );
      expect(Math.abs(gaps.left - (spare - HERO_MIN_RIGHT_GAP)), `${label} left gap`).toBeLessThan(
        2
      );
    } else {
      // Narrower than the full-height car: the car fills the space left of the 16 px gap.
      placement = "shrunk";
      expect(
        Math.abs(geometry.image.width - (free - HERO_MIN_RIGHT_GAP)),
        `${label} car fills the space`
      ).toBeLessThan(2);
    }
  }
  geometry.side = { ...gaps, placement };
  return geometry;
}

const HERO_WIDTHS = { desktop: [1707, 1440, 1280, 1024, 768, 640], mobile: [390, 320] } as const;

function heroWidths(testInfo: TestInfo): readonly number[] {
  return testInfo.project.name === "desktop" ? HERO_WIDTHS.desktop : HERO_WIDTHS.mobile;
}

/**
 * The measured cases must include what the project is for: on desktop the car beside the text
 * with a true 3:1 split at one width at least (the widest has hundreds of pixels to spare) and the
 * stacked layout; on phones only the stacked layout.
 */
function expectHeroCoverage(testInfo: TestInfo, placements: readonly string[]) {
  expect(placements).toContain("stacked");
  if (testInfo.project.name === "desktop") expect(placements).toContain("split");
  else expect(new Set(placements)).toEqual(new Set(["stacked"]));
}

/** Opens the import dialog, chooses the synthetic archive and waits for the preview. */
async function previewImport(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Import BMW archive (XML)" }).click();
  const importDialog = dialog(page, "Import BMW archive (XML)");
  await expect(importDialog).toBeVisible();
  await importDialog.getByLabel(/CarData archive \(XML\)/).setInputFiles(await archiveFile());
  await expect(importDialog.getByTestId("import-preview")).toBeVisible({
    timeout: MUTATION_TIMEOUT
  });
  return importDialog;
}

async function applyImport(page: Page, importDialog: Locator) {
  await settled(page, async () => {
    await importDialog.getByRole("button", { name: "Apply import" }).click();
    await expect(importDialog).toBeHidden({ timeout: MUTATION_TIMEOUT });
  });
}

function factRow(page: Page, group: string, label: string): Locator {
  return page
    .getByTestId(`fact-group-${group}`)
    .getByTestId("fact-row")
    .filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }) });
}

function optionRow(page: Page, code: string): Locator {
  return page
    .getByTestId("option-row")
    .filter({ has: page.getByTestId("option-code").getByText(code, { exact: true }) });
}

test("empty state with both header buttons; dialogs return focus", async ({ page }, testInfo) => {
  await gotoFactory(page);
  // M12c: no description under the title.
  await expect(page.getByText("How your car left the factory.")).toHaveCount(0);
  const empty = page.getByTestId("factory-empty");
  await expect(empty).toContainText("No factory data yet.");
  await expect(empty).toContainText(
    "Import your BMW CarData archive (MyBMW portal → BMW CarData) or enter the details yourself."
  );
  await expect(empty.getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Import BMW archive (XML)" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(1);
  await expect(page.getByTestId("factory-hero")).toHaveCount(0);
  await expect(page.getByTestId("option-codes")).toContainText("Option codes (0)");
  await checkWidths(page, testInfo, "empty");

  for (const name of ["Import BMW archive (XML)", "Edit"]) {
    const trigger = page.getByTestId("page-actions").getByRole("button", { name, exact: true });
    await trigger.click();
    const opened = page.getByRole("dialog");
    await expect(opened).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(opened).toBeHidden();
    await expect(trigger).toBeFocused();
  }

  // Without an image the Overview hero keeps its layout and has the Factory specification link.
  await openPage(page, "/");
  await expect(page.getByTestId("hero-image")).toHaveCount(0);
  await expect(page.getByTestId("vehicle-paint")).toHaveCount(0);
  await expect(page.getByTestId("factory-link")).toHaveText(/Factory specification/);
});

test("import the archive: preview, apply, facts, options and the unmirrored image", async ({
  page
}, testInfo) => {
  await gotoFactory(page);
  const importDialog = await previewImport(page);
  const preview = importDialog.getByTestId("import-preview");
  await expect(preview).toContainText("VIN matches this car");
  await expect(preview).toContainText("WBSYNTH0000000001");
  await expect(importDialog.getByTestId("import-fact-changes")).toContainText(
    "Paint: Long Beach Blue metallic (C16)"
  );
  await expect(importDialog.getByTestId("import-fact-changes")).toContainText(
    "Steering: Left-hand drive"
  );
  await expect(importDialog.getByTestId("import-options")).toContainText(
    "8 options added: 01CA, 02MK, 0712, 08KA, 0760, ZZ01, 0674, ZZ02"
  );
  await expect(importDialog.getByTestId("import-image")).toHaveText("The BMW image will be added.");
  await reviewScreenshot(page, `m10a-import-preview-${testInfo.project.name}`);
  await applyImport(page, importDialog);

  const hero = page.getByTestId("factory-hero");
  await expect(hero.getByRole("heading", { level: 2 })).toHaveText("BMW M2 Competition");
  await expect(page.getByTestId("factory-meta")).toHaveText("F87 · 2U71 · S55");
  await expect(page.getByTestId("factory-paint")).toContainText("Long Beach Blue metallic");
  await expect(page.getByTestId("factory-paint")).toContainText("C16");
  await expect(page.getByTestId("factory-built")).toHaveText("Built 13 Mar 2020");
  const image = page.getByTestId("factory-image");
  await expect(image).toHaveAttribute("alt", "BMW image of your M2 Competition");
  await expect
    .poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  expect(await image.evaluate((element) => getComputedStyle(element).transform)).toBe("none");
  // M10a follow-up: the stored image is trimmed to the silhouette, so its own aspect ratio is wide.
  const natural = await image.evaluate((element) => ({
    width: (element as HTMLImageElement).naturalWidth,
    height: (element as HTMLImageElement).naturalHeight
  }));
  expect(natural.width / natural.height).toBeGreaterThan(2.4);
  const factoryIds = {
    card: "factory-hero",
    text: "factory-hero-text",
    image: "factory-image",
    clearRight: 0,
    heightCap: 160
  };
  const viewport = page.viewportSize();
  const placements: (HeroPlacement | "stacked")[] = [];
  for (const width of heroWidths(testInfo)) {
    const geometry = await heroGeometry(page, width, factoryIds);
    placements.push(geometry.side?.placement ?? "stacked");
    await reviewScreenshot(page, `m10a-factory-hero-${width}`, { fullPage: false });
  }
  expectHeroCoverage(testInfo, placements);
  if (viewport) await page.setViewportSize(viewport);

  await expect(factRow(page, "vehicle", "Steering")).toContainText("Left-hand drive");
  await expect(factRow(page, "vehicle", "Steering").getByTestId("fact-source")).toHaveText(
    "CarData"
  );
  await expect(factRow(page, "colour_trim", "Paint")).toContainText("C16");
  await expect(factRow(page, "identification", "VIN")).toContainText("WBSYNTH0000000001");
  await expect(factRow(page, "identification", "VIN").getByTestId("fact-source")).toHaveCount(0);
  await expect(page.getByTestId("fact-group-production")).toBeVisible();
  // Empty groups are hidden.
  await expect(page.getByTestId("fact-group-other")).toHaveCount(0);
  await expect(page.getByTestId("option-codes")).toContainText("Option codes (8)");
  // M11b follow-up: the fact groups flow in two columns from 1024 px (no empty space beside a
  // short card), in one column below.
  const factGroups = page.getByTestId("fact-groups").locator(":scope > *");
  expect(await factGroups.count()).toBeGreaterThan(2);
  await expectFlowingColumns(factGroups, testInfo.project.name === "desktop" ? 2 : 1);
  await reviewScreenshot(page, `m11b-factory-${testInfo.project.name}`);
  await checkWidths(page, testInfo, "full");
});

test("search options and toggle the technical and market codes", async ({ page }) => {
  await gotoFactory(page);
  const card = page.getByTestId("option-codes");
  await expect(card.getByTestId("option-group-technical_market")).toHaveCount(0);
  const toggle = card.getByTestId("technical-toggle");
  await expect(toggle).toHaveText("Show technical and market codes (2)");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(card.getByTestId("option-group-technical_market")).toContainText(
    "Oil service interval 24 months / 30,000 km"
  );
  await toggle.click();
  await expect(card.getByTestId("option-group-technical_market")).toHaveCount(0);

  await expect(card.getByTestId("option-group-other")).toContainText("Name not known");
  const search = card.getByRole("searchbox", { name: "Search code or name" });
  // BMW's original wording is searchable; the tidied name is shown.
  await search.fill("transm.");
  await expect(card.getByTestId("option-row")).toHaveCount(1);
  await expect(optionRow(page, "02MK")).toContainText("M twin-clutch transmission with Drivelogic");
  await expect(card.getByTestId("technical-toggle")).toHaveCount(0);
  // Search covers the collapsed technical group too.
  await search.fill("01ca");
  await expect(optionRow(page, "01CA")).toBeVisible();
  await search.fill("no such option");
  await expect(card.getByTestId("options-no-match")).toBeVisible();
  await search.fill("");
  await expect(card.getByTestId("technical-toggle")).toBeVisible();
});

test("add, rename and remove an option", async ({ page }) => {
  await gotoFactory(page);
  const card = page.getByTestId("option-codes");
  const add = card.getByRole("button", { name: "Add option" });
  await add.click();
  const addDialog = dialog(page, "Add option");
  await addDialog.getByRole("textbox", { name: /^Code/ }).fill("zz03");
  await expect(addDialog).toContainText("This code isn't in the catalogue, so it needs a name.");
  await addDialog.getByRole("button", { name: "Add option" }).click();
  await expect(addDialog.getByRole("alert")).toContainText("needs a name");
  await addDialog.getByRole("textbox", { name: /^Name/ }).fill("Synthetic splitter");
  await addDialog.getByLabel("Source").selectOption({ label: "BMW AIR report" });
  await settled(page, async () => {
    await addDialog.getByRole("button", { name: "Add option" }).click();
    await expect(addDialog).toBeHidden({ timeout: MUTATION_TIMEOUT });
  });
  await expect(add).toBeFocused();
  await expect(card.getByTestId("option-group-other")).toContainText("Synthetic splitter");
  await expect(card).toContainText("Option codes (9)");

  // Rename through the row menu (keyboard), focus returns to the menu button.
  const menuButton = card.getByRole("button", { name: "Actions for option ZZ03" });
  await menuButton.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menuButton).toBeFocused();
  await menuButton.click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const rename = dialog(page, "Rename ZZ03");
  await rename.getByRole("textbox", { name: /^Name/ }).fill("Synthetic front splitter");
  await settled(page, async () => {
    await rename.getByRole("button", { name: "Save name" }).click();
    await expect(rename).toBeHidden({ timeout: MUTATION_TIMEOUT });
  });
  await expect(optionRow(page, "ZZ03")).toContainText("Synthetic front splitter");
  await expect(card.getByRole("button", { name: "Actions for option ZZ03" })).toBeFocused();

  await card.getByRole("button", { name: "Actions for option ZZ03" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Remove option ZZ03?" });
  await expect(confirm).toContainText("It was entered by hand.");
  await settled(page, async () => {
    await confirm.getByRole("button", { name: "Remove option" }).click();
    await expect(confirm).toBeHidden({ timeout: MUTATION_TIMEOUT });
  });
  await expect(optionRow(page, "ZZ03")).toHaveCount(0);
  await expect(card).toContainText("Option codes (8)");
});

test("edit facts by hand; a re-import keeps them", async ({ page }, testInfo) => {
  await gotoFactory(page);
  const trigger = page
    .getByTestId("page-actions")
    .getByRole("button", { name: "Edit", exact: true });
  await trigger.click();
  const edit = dialog(page, "Edit factory specification");
  await expect(edit).toBeVisible();
  // Hints instead of example placeholders.
  const plant = edit.getByTestId("edit-fact-plant").getByRole("textbox", { name: /^Plant/ });
  expect(await plant.getAttribute("placeholder")).toBeNull();
  const paint = edit.getByTestId("edit-fact-paint");
  await paint.getByRole("textbox", { name: "Paint", exact: true }).fill("Long Beach Blue");
  // Editing a CarData value makes it your entry; choose the AIR report instead.
  await expect(paint.getByLabel("Source of Paint")).toHaveValue("owner");
  await paint.getByLabel("Source of Paint").selectOption({ label: "BMW AIR report" });
  await plant.fill("Leipzig");
  await edit
    .getByTestId("edit-fact-power_kw")
    .getByRole("textbox", { name: /^Power/ })
    .fill("302");
  await edit.getByRole("button", { name: "Add field" }).click();
  const custom = edit.getByTestId("edit-custom-field");
  await custom.getByRole("textbox", { name: "Label" }).fill("Keys");
  await custom.getByRole("textbox", { name: "Value" }).fill("2");
  await reviewScreenshot(page, `m10a-edit-${testInfo.project.name}`);
  await settled(page, async () => {
    await edit.getByRole("button", { name: "Save", exact: true }).click();
    await expect(edit).toBeHidden({ timeout: MUTATION_TIMEOUT });
  });
  await expect(trigger).toBeFocused();
  await expect(factRow(page, "colour_trim", "Paint")).toContainText("Long Beach Blue");
  await expect(factRow(page, "colour_trim", "Paint").getByTestId("fact-source")).toHaveText("AIR");
  await expect(factRow(page, "production", "Plant").getByTestId("fact-source")).toHaveText(
    "Own entry"
  );
  await expect(factRow(page, "other", "Keys")).toContainText("2");
  await expect(page.getByTestId("factory-meta")).toHaveText("F87 · 2U71 · S55 · 302 kW");
  await expect(page.getByTestId("factory-built")).toHaveText("Built 13 Mar 2020 in Leipzig");

  const importDialog = await previewImport(page);
  await expect(importDialog.getByTestId("import-kept")).toContainText(
    "Paint: Long Beach Blue (C16) (archive: Long Beach Blue metallic (C16))"
  );
  await expect(importDialog.getByTestId("import-image")).toHaveText("The BMW image is unchanged.");
  await applyImport(page, importDialog);
  await expect(factRow(page, "colour_trim", "Paint").getByTestId("fact-value")).toHaveText(
    "Long Beach Blue"
  );
});

test("attach a document to the factory specification", async ({ page }, testInfo) => {
  await gotoFactory(page);
  const files = page.getByRole("region", {
    name: "Build sheet and documents of the factory specification"
  });
  const picker = files.getByLabel("Attach file to the factory specification");
  await expect(picker).toHaveAttribute("accept", /application\/pdf/);
  await settled(page, async () => {
    await picker.setInputFiles({
      name: "Synthetic AIR report.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(syntheticPdf("synthetic e2e AIR report"))
    });
  });
  await expect(files.getByRole("link", { name: /Download Synthetic AIR report/ })).toBeVisible({
    timeout: MUTATION_TIMEOUT
  });
  await expect(files.getByTestId("attachment-name")).toHaveText(["Synthetic AIR report.pdf"]);
  await reviewScreenshot(page, `m10a-documents-${testInfo.project.name}`);
});

test("the Overview hero shows the mirrored image and the link, without a paint line", async ({
  page
}, testInfo) => {
  await openPage(page, "/");
  const image = page.getByTestId("hero-image");
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute("alt", "BMW image of your M2 Competition");
  expect(await image.evaluate((element) => getComputedStyle(element).transform)).toBe(MIRRORED);
  // M10a follow-up: no paint line on the Overview (it stays on the Factory Specification page).
  await expect(page.getByTestId("vehicle-paint")).toHaveCount(0);
  await expect(page.getByTestId("overview-hero")).not.toContainText("Long Beach Blue");
  await expect(page.getByTestId("vehicle-identity")).toHaveText("F87 · 2020 · S55");
  await expect(page.getByTestId("factory-link")).toBeVisible();
  const overviewIds = {
    card: "overview-hero",
    text: "hero-text",
    image: "hero-image",
    clearRight: 112,
    heightCap: 176
  };
  const stripes = page.getByTestId("hero-stripes");
  const viewport = page.viewportSize();
  const placements: (HeroPlacement | "stacked")[] = [];
  for (const width of heroWidths(testInfo)) {
    const geometry = await heroGeometry(page, width, overviewIds);
    placements.push(geometry.side?.placement ?? "stacked");
    // The car stays left of the stripes' skewed edge wherever their heights meet.
    const stripesBox = await boxOf(stripes);
    if (overlaps(geometry.image, { ...stripesBox, left: geometry.card.left })) {
      const lowest = Math.min(geometry.image.bottom, stripesBox.bottom);
      expect(geometry.image.right, `${width}px car over stripes`).toBeLessThanOrEqual(
        await stripesLeftEdge(stripes, lowest)
      );
    }
    // Beside the text the card is shorter than before the follow-up (about 280 px at the owner's
    // 1707 px viewport).
    if (geometry.side) expect(geometry.card.height).toBeLessThan(220);
    await reviewScreenshot(page, `m10a-overview-hero-${width}`, { fullPage: false });
  }
  expectHeroCoverage(testInfo, placements);
  if (viewport) await page.setViewportSize(viewport);
  await checkWidths(page, testInfo, "overview-hero");

  await settled(page, async () => {
    await page.getByTestId("factory-link").click();
  });
  await expect(page).toHaveURL(/\/factory-specification$/);
  expect(
    await page
      .getByTestId("factory-image")
      .evaluate((element) => getComputedStyle(element).transform)
  ).toBe("none");
});

test("remove the image from the edit dialog (confirmed, the file is deleted)", async ({ page }) => {
  await gotoFactory(page);
  await page.getByTestId("page-actions").getByRole("button", { name: "Edit", exact: true }).click();
  const edit = dialog(page, "Edit factory specification");
  await edit.getByRole("button", { name: "Remove image" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Remove the BMW image?" });
  await expect(confirm).toContainText("The image file is deleted.");
  await settled(page, async () => {
    await confirm.getByRole("button", { name: "Remove and delete file" }).click();
    await expect(confirm).toBeHidden({ timeout: MUTATION_TIMEOUT });
  });
  await page.keyboard.press("Escape");
  await expect(edit).toBeHidden();
  await expect(page.getByTestId("factory-image")).toHaveCount(0);
  // The facts stay; the hero is text only.
  await expect(page.getByTestId("factory-hero")).toContainText("BMW M2 Competition");
});
