import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  syntheticHeicHeader,
  syntheticJpegWithExifDates,
  syntheticPng,
  syntheticWebp
} from "@mboard/integrations/testing";
import { expect, test, type Locator, type Page, type TestInfo } from "./fixtures";

import { accountEmail, openPage, reloadPage, reviewScreenshot, signIn } from "./helpers";

// Milestone 10b: the Gallery (ADR-023). One synthetic account per project (`e2e-m10b-<project>`,
// desktop and mobile) owns one vehicle with an empty gallery (see `seedGalleryFixtures`); the tests
// run in order and build on each other. Every image is generated in the test (synthetic EXIF dates
// and GPS, a synthetic HEIC header); nothing real is uploaded.

test.describe.configure({ mode: "serial" });

const MUTATION_TIMEOUT = 30_000;

const storageState = join(
  tmpdir(),
  `mboard-e2e-m10b-${process.env.TEST_WORKER_INDEX ?? "main"}.json`
);
test.use({ storageState });

test.beforeAll(async ({ browser }, testInfo) => {
  if (testInfo.project.name === "tablet") return;
  const baseURL = testInfo.project.use.baseURL;
  if (!baseURL) throw new Error("The Playwright baseURL is not configured.");
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await signIn(page, accountEmail("m10b", testInfo));
  await context.storageState({ path: storageState });
  await context.close();
});

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name === "tablet", "M10b flows run on desktop and mobile.");
});

function dialog(page: Page, name: string): Locator {
  return page.getByRole("dialog", { name });
}

async function gotoGallery(page: Page, query = "") {
  await openPage(page, `/gallery${query}`);
  await expect(page.getByRole("heading", { level: 1, name: "Gallery" })).toBeVisible();
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(dimensions.scrollWidth, `${label} overflowed`).toBeLessThanOrEqual(dimensions.clientWidth);
}

/** Grid columns by breakpoint: 2 below 360 px, 3 on phones, 4 from 768, 5 from 1280, 6 from 1536. */
function expectedColumns(width: number): number {
  if (width >= 1536) return 6;
  if (width >= 1280) return 5;
  if (width >= 768) return 4;
  if (width >= 360) return 3;
  return 2;
}

/** The number of tiles in the grid's first row, measured. */
async function firstRowColumns(page: Page): Promise<number> {
  return page.getByTestId("photo-tile").evaluateAll((tiles) => {
    const tops = tiles.map((tile) => Math.round(tile.getBoundingClientRect().top));
    const first = tops[0];
    return tops.filter((top) => top === first).length;
  });
}

/** Every grid thumbnail has loaded and decoded through the private content route. */
async function expectThumbnailsLoaded(page: Page) {
  await expect
    .poll(() =>
      page
        .getByTestId("photo-tile")
        .locator("img")
        .evaluateAll((images) =>
          images.every((image) => {
            const element = image as HTMLImageElement;
            return element.complete && element.naturalWidth > 0;
          })
        )
    )
    .toBe(true);
}

/**
 * The phone viewer (below md) at the current viewport: it fills the screen and never scrolls, even
 * when the last action is brought into view; the image area sits on top, at least 40% of the
 * screen; the panel directly below takes its content height up to 60% (scrolling inside beyond
 * that); together they fill the viewer exactly. Returns the measured geometry.
 */
async function expectPhoneViewerFits(viewer: Locator, name: string) {
  await viewer.getByRole("button", { name: "Delete photo" }).scrollIntoViewIfNeeded();
  await expect(viewer.getByRole("button", { name: "Delete photo" })).toBeInViewport();
  const geometry = await viewer.evaluate((element) => {
    const box = (target: Element | null) => {
      const rect = target?.getBoundingClientRect();
      return { top: rect?.top ?? 0, bottom: rect?.bottom ?? 0, height: rect?.height ?? 0 };
    };
    const panel = element.querySelector('[data-testid="viewer-panel"]');
    return {
      screenHeight: window.innerHeight,
      viewer: box(element),
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      scrollTop: element.scrollTop,
      overflowY: getComputedStyle(element).overflowY,
      area: box(element.querySelector('[data-testid="viewer-image-area"]')),
      panel: box(panel),
      panelScrollHeight: panel?.scrollHeight ?? 0
    };
  });
  expect(geometry.overflowY, name).toBe("hidden");
  expect(geometry.scrollHeight, `${name}: the viewer overflows`).toBeLessThanOrEqual(
    geometry.clientHeight + 1
  );
  expect(geometry.scrollTop, `${name}: the viewer scrolled`).toBe(0);
  expect(Math.abs(geometry.viewer.top), name).toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.viewer.height - geometry.screenHeight), name).toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.area.top - geometry.viewer.top), name).toBeLessThanOrEqual(1);
  expect(geometry.area.height, `${name}: image area`).toBeGreaterThanOrEqual(
    0.4 * geometry.screenHeight - 1
  );
  expect(Math.abs(geometry.panel.top - geometry.area.bottom), name).toBeLessThanOrEqual(1);
  expect(geometry.panel.bottom, name).toBeLessThanOrEqual(geometry.viewer.bottom + 1);
  expect(
    Math.abs(
      geometry.panel.height - Math.min(geometry.panelScrollHeight, 0.6 * geometry.screenHeight)
    ),
    `${name}: panel height`
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(geometry.area.height + geometry.panel.height - geometry.viewer.height),
    name
  ).toBeLessThanOrEqual(1);
  return geometry;
}

/** The project width plus 1024 px (desktop) or 320 px (phone), without horizontal overflow. */
async function checkWidths(
  page: Page,
  testInfo: TestInfo,
  label: string,
  options: { columns?: boolean } = {}
) {
  const original = page.viewportSize();
  if (!original) throw new Error("No viewport.");
  const extra = testInfo.project.name === "desktop" ? 1024 : 320;
  for (const width of [original.width, extra]) {
    await page.setViewportSize({ width, height: original.height });
    await expectNoHorizontalOverflow(page, `${width}px ${label}`);
    if (options.columns) {
      await expectThumbnailsLoaded(page);
      const tiles = await page.getByTestId("photo-tile").count();
      expect(await firstRowColumns(page), `${width}px columns`).toBe(
        Math.min(tiles, expectedColumns(width))
      );
    }
    await reviewScreenshot(
      page,
      `m10b-${label}-${width === original.width ? testInfo.project.name : width}`
    );
  }
  await page.setViewportSize(original);
}

/** Runs an action that refreshes the page data and waits for that response to end. */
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

function quickActionsTrigger(page: Page, testInfo: TestInfo): Locator {
  return testInfo.project.name === "mobile"
    ? page.getByRole("button", { name: "Open quick actions" })
    : page.getByRole("button", { name: "Quick actions", exact: true });
}

async function photoFiles() {
  const jpeg = (name: string, taken: string, colour: { r: number; g: number; b: number }) =>
    syntheticJpegWithExifDates({ dateTimeOriginal: taken, colour, width: 800, height: 600 }).then(
      (bytes) => ({ name, mimeType: "image/jpeg", buffer: Buffer.from(bytes) })
    );
  return [
    await jpeg("IMG_0001.jpg", "2025:07:12 14:03:22", { r: 200, g: 40, b: 40 }),
    await jpeg("IMG_0002.jpg", "2024:05:06 07:08:09", { r: 40, g: 200, b: 40 }),
    await jpeg("IMG_0003.jpg", "2023:03:04 05:06:07", { r: 40, g: 40, b: 200 }),
    {
      name: "Screenshot.png",
      mimeType: "image/png",
      buffer: Buffer.from(await syntheticPng(900, 300))
    },
    {
      name: "Export.webp",
      mimeType: "image/webp",
      buffer: Buffer.from(await syntheticWebp(300, 400))
    },
    { name: "IMG_0004.HEIC", mimeType: "image/heic", buffer: Buffer.from(syntheticHeicHeader()) }
  ];
}

const tiles = (page: Page) => page.getByTestId("photo-tile");

test("the empty gallery and the Add photo quick action", async ({ page }, testInfo) => {
  await gotoGallery(page);
  // M12c: no description under the title.
  await expect(page.getByText("Photos of your car, in albums.")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Albums (0)" })).toBeVisible();
  await expect(page.getByText("No albums yet.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "All photos (0)" })).toBeVisible();
  await expect(page.getByText("No photos yet.")).toBeVisible();
  await expect(page.getByText("Upload photos from your phone or computer.")).toBeVisible();
  await expect(page.getByTestId("gallery-usage")).toContainText("Less than 1 MB used");
  await expect(page.getByRole("button", { name: "Select" })).toHaveCount(0);
  await checkWidths(page, testInfo, "empty");

  // "Add photo" opens the Gallery's upload dialog through `/gallery?upload=1`.
  await openPage(page, "/");
  await quickActionsTrigger(page, testInfo).click();
  const menu = dialog(page, "Quick actions");
  const action = menu.getByRole("button", { name: /Add photo/ });
  await expect(action).toBeEnabled();
  await action.click();
  await expect(page).toHaveURL(/\/gallery\?upload=1$/);
  const upload = dialog(page, "Upload photos");
  await expect(upload).toBeVisible();
  const picker = upload.getByLabel("Photos");
  await expect(picker).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");
  await expect(picker).toHaveAttribute("multiple", "");
  await expect(upload.getByText("Choose up to 20 photos at a time.")).toBeVisible();
  await reviewScreenshot(page, `m10b-upload-dialog-${testInfo.project.name}`);
  // More than 20 files are refused before anything is sent.
  const many = Array.from({ length: 21 }, (_, index) => ({
    name: `Synthetic ${index}.png`,
    mimeType: "image/png",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47])
  }));
  await picker.setInputFiles(many);
  await upload.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(upload.locator("#gallery-upload-status")).toHaveText(
    "Choose up to 20 photos at a time."
  );
  await expect(upload.getByTestId("upload-rows")).toHaveCount(0);
  // Closing refreshes the grid; wait for it so the next navigation never aborts it.
  await settled(page, () => upload.getByRole("button", { name: "Cancel" }).click());
  await expect(upload).toBeHidden();
  // The URL no longer reopens the dialog, and focus is on the header's upload button.
  await expect(page).toHaveURL(/\/gallery$/);
  await expect(page.getByRole("button", { name: "Upload photos" })).toBeFocused();
});

test("uploads photos one by one, refuses HEIC and orders the grid by date taken", async ({
  page
}, testInfo) => {
  await gotoGallery(page);
  const trigger = page.getByRole("button", { name: "Upload photos" });
  await trigger.click();
  const upload = dialog(page, "Upload photos");
  await upload.getByLabel("Photos").setInputFiles(await photoFiles());
  await upload.getByRole("button", { name: "Upload", exact: true }).click();
  const rows = upload.getByTestId("upload-row");
  await expect(rows).toHaveCount(6);
  await expect(upload.getByText("5 of 6 photos uploaded.")).toBeVisible({
    timeout: MUTATION_TIMEOUT
  });
  await expect(rows.and(page.locator('[data-state="done"]'))).toHaveCount(5);
  // The HEIC file fails on its own row with the specified message; the others continued.
  const heic = rows.filter({ hasText: "IMG_0004.HEIC" });
  await expect(heic).toHaveAttribute("data-state", "error");
  await expect(heic).toContainText(
    "HEIC photos aren't supported. Upload from your iPhone through the browser (it converts to JPEG), or export as JPEG."
  );
  await settled(page, () => upload.getByRole("button", { name: "Done" }).click());
  await expect(upload).toBeHidden();
  await expect(trigger).toBeFocused();

  await expect(page.getByRole("heading", { name: "All photos (5)" })).toBeVisible();
  await expect(tiles(page)).toHaveCount(5);
  // Photos without a capture date sort by when they were added (today), so they come first; the
  // dated ones follow newest first.
  const labels = await tiles(page).evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("aria-label") ?? "")
  );
  expect(labels.slice(2)).toEqual([
    "Photo, taken 12 Jul 2025",
    "Photo, taken 6 May 2024",
    "Photo, taken 4 Mar 2023"
  ]);
  expect(labels.slice(0, 2).every((label) => label.startsWith("Photo, added "))).toBe(true);
  // Thumbnails carry their own dimensions and load lazily.
  const image = tiles(page).first().locator("img");
  await expect(image).toHaveAttribute("loading", "lazy");
  await expect(image).toHaveAttribute("width", /^\d+$/);
  await expect(page.getByTestId("gallery-usage")).toContainText(/MB used/);
  await checkWidths(page, testInfo, "gallery", { columns: true });
});

test("albums: create, refuse a duplicate, add through select mode and open the album", async ({
  page
}, testInfo) => {
  await gotoGallery(page);
  const newAlbum = page.getByRole("button", { name: "New album" });
  await newAlbum.click();
  let form = dialog(page, "New album");
  await form.getByLabel("Name").fill("Track day");
  await settled(page, () => form.getByRole("button", { name: "Create album" }).click());
  await expect(form).toBeHidden();
  await expect(newAlbum).toBeFocused();
  await expect(page.getByTestId("gallery-status")).toContainText("Album “Track day” created.");
  await expect(page.getByRole("heading", { name: "Albums (1)" })).toBeVisible();
  const albumTile = page.getByTestId("album-tile").filter({ hasText: "Track day" });
  await expect(albumTile).toContainText("0 photos");

  await newAlbum.click();
  form = dialog(page, "New album");
  await form.getByLabel("Name").fill("TRACK DAY");
  await form.getByRole("button", { name: "Create album" }).click();
  await expect(form.getByRole("alert")).toHaveText("You already have an album with that name.");
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();

  // Select mode: Space toggles a focused tile, a click toggles another.
  await page.getByRole("button", { name: "Select" }).click();
  const toolbar = page.getByTestId("selection-toolbar");
  await expect(toolbar).toContainText("0 selected");
  const first = tiles(page).nth(2);
  await first.focus();
  await page.keyboard.press("Space");
  await expect(first).toHaveAttribute("aria-checked", "true");
  await tiles(page).nth(3).click();
  await expect(toolbar).toContainText("2 selected");
  await reviewScreenshot(page, `m10b-select-${testInfo.project.name}`);
  await toolbar.getByRole("button", { name: "Add to album" }).click();
  const picker = dialog(page, "Add to album");
  await settled(page, () => picker.getByRole("button", { name: /Track day/ }).click());
  await expect(picker).toBeHidden();
  await expect(page.getByTestId("gallery-status")).toContainText("Added 2 photos to Track day.");
  await expect(toolbar).toBeHidden();
  await expect(albumTile).toContainText("2 photos");

  // Select all on this page, then Cancel clears the selection.
  await page.getByRole("button", { name: "Select" }).click();
  await toolbar.getByRole("button", { name: "Select all on this page" }).click();
  await expect(toolbar).toContainText("5 selected");
  await toolbar.getByRole("button", { name: "Cancel" }).click();
  await expect(toolbar).toBeHidden();

  // The album page lists its photos; uploads and "Add photos" add to it; Rename renames it.
  await albumTile.click();
  await expect(page).toHaveURL(/\/gallery\?album=[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 2, name: "Track day" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to Gallery" })).toBeVisible();
  await expect(tiles(page)).toHaveCount(2);
  await page.getByRole("button", { name: "Upload photos" }).click();
  const upload = dialog(page, "Upload photos");
  await expect(upload.getByLabel("Album (optional)")).toHaveValue(
    new URL(page.url()).searchParams.get("album") ?? ""
  );
  await upload.getByLabel("Photos").setInputFiles({
    name: "Paddock.png",
    mimeType: "image/png",
    buffer: Buffer.from(await syntheticPng(640, 480))
  });
  await upload.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(upload.getByText("The photo was uploaded.")).toBeVisible({
    timeout: MUTATION_TIMEOUT
  });
  await settled(page, () => upload.getByRole("button", { name: "Done" }).click());
  await expect(tiles(page)).toHaveCount(3);

  await page.getByRole("button", { name: "Add photos" }).click();
  const add = dialog(page, "Add photos");
  const choices = add.getByTestId("add-photos-tile");
  await expect(choices).toHaveCount(6);
  await expect(choices.and(page.locator('[aria-disabled="true"]'))).toHaveCount(3);
  await add.locator('[data-testid="add-photos-tile"][aria-disabled="false"]').first().click();
  await settled(page, () => add.getByRole("button", { name: "Add 1 photo" }).click());
  await expect(add).toBeHidden();
  await expect(page.getByTestId("gallery-status")).toContainText("Added 1 photo to Track day.");
  await expect(page.getByText("4 photos")).toBeVisible();

  await page.getByRole("button", { name: "Rename" }).click();
  form = dialog(page, "Rename album");
  await expect(form.getByLabel("Name")).toHaveValue("Track day");
  await form.getByLabel("Name").fill("Track days 2025");
  await settled(page, () => form.getByRole("button", { name: "Save name" }).click());
  await expect(page.getByRole("heading", { level: 2, name: "Track days 2025" })).toBeVisible();
  await checkWidths(page, testInfo, "album", { columns: true });
});

test("the viewer moves through photos, edits the caption, sets the cover and survives a reload", async ({
  page
}, testInfo) => {
  await gotoGallery(page);
  await page.getByTestId("album-tile").filter({ hasText: "Track days 2025" }).click();
  await expect(tiles(page)).toHaveCount(4);
  await tiles(page).first().click();
  const viewer = page.getByTestId("photo-viewer");
  await expect(viewer).toBeVisible();
  await expect(page).toHaveURL(/album=[0-9a-f-]{36}&photo=[0-9a-f-]{36}$/);
  await expect(viewer.getByTestId("viewer-position")).toHaveText("1 of 4");
  await expect(viewer.getByRole("button", { name: "Previous photo" })).toBeDisabled();
  // The panel does not move when the next photo has another shape (no layout jump). On phones it
  // sits at the bottom and grows upwards with its content (photo 3 has a place line, photo 1 not),
  // so there its bottom edge and the title's place within it stay put; on desktop the title does.
  const panelGeometry = () =>
    viewer.evaluate((element) => {
      const panel = element.querySelector('[data-testid="viewer-panel"]')?.getBoundingClientRect();
      const title = element.querySelector('[data-testid="viewer-date"]')?.getBoundingClientRect();
      return {
        titleX: title?.x ?? 0,
        titleY: title?.y ?? 0,
        titleInPanel: (title?.y ?? 0) - (panel?.top ?? 0),
        panelBottom: panel?.bottom ?? 0
      };
    });
  const before = await panelGeometry();
  await page.keyboard.press("ArrowRight");
  await expect(viewer.getByTestId("viewer-position")).toHaveText("2 of 4");
  await viewer.getByRole("button", { name: "Next photo" }).click();
  await expect(viewer.getByTestId("viewer-position")).toHaveText("3 of 4");
  await expect(viewer.getByTestId("viewer-image")).toBeVisible();
  const after = await panelGeometry();
  expect(after.titleX).toBeCloseTo(before.titleX, 0);
  expect(after.titleInPanel).toBeCloseTo(before.titleInPanel, 0);
  expect(after.panelBottom).toBeCloseTo(before.panelBottom, 0);
  if (testInfo.project.name === "desktop") expect(after.titleY).toBeCloseTo(before.titleY, 0);
  await page.keyboard.press("ArrowLeft");
  await expect(viewer.getByTestId("viewer-position")).toHaveText("2 of 4");
  await expect(viewer.getByTestId("viewer-date")).toHaveText(/^(Taken|Added) \d{1,2} \w{3} \d{4}$/);

  // Caption: add, then it shows; Set as album cover.
  await viewer.getByRole("button", { name: "Add caption" }).click();
  await viewer.getByLabel("Caption").fill("Fresh wax before the season");
  await viewer.getByRole("button", { name: "Save caption" }).click();
  await expect(viewer.getByTestId("viewer-caption")).toHaveText("Fresh wax before the season");
  await settled(page, () => viewer.getByRole("button", { name: "Set as album cover" }).click());
  await expect(viewer.getByText("Album cover", { exact: true })).toBeVisible();
  await expect(viewer.getByTestId("viewer-albums")).toContainText("Track days 2025");
  const download = viewer.getByRole("link", { name: "Download" });
  await expect(download).toHaveAttribute("href", /content\?size=full&download=1$/);
  const file = await page.request.get((await download.getAttribute("href")) ?? "");
  expect(file.status()).toBe(200);
  expect(file.headers()["content-type"]).toBe("image/webp");
  expect(file.headers()["content-disposition"]).toMatch(
    /^attachment; filename="MBoard photo \d{4}-\d{2}-\d{2}\.webp"/
  );
  await reviewScreenshot(page, `m10b-viewer-${testInfo.project.name}`);

  // A deep link reopens the same photo after a reload.
  const url = page.url();
  await reloadPage(page);
  expect(page.url()).toBe(url);
  await expect(viewer).toBeVisible();
  await expect(viewer.getByTestId("viewer-caption")).toHaveText("Fresh wax before the season");

  // Add to another album from the viewer (a new one), then remove that chip again.
  await viewer.getByRole("button", { name: "Add to album" }).click();
  const picker = dialog(page, "Add to album");
  await picker.getByLabel("New album").fill("Favourites");
  await settled(page, () => picker.getByRole("button", { name: "Create and add" }).click());
  await expect(picker).toBeHidden();
  await expect(viewer.getByTestId("viewer-albums")).toContainText("Favourites");
  await settled(page, () => viewer.getByRole("button", { name: "Remove from Favourites" }).click());
  await expect(viewer.getByTestId("viewer-albums")).not.toContainText("Favourites");

  // Escape closes the viewer and returns focus to the photo's tile.
  const photoId = new URL(page.url()).searchParams.get("photo") ?? "";
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(page).toHaveURL(/\/gallery\?album=[0-9a-f-]{36}$/);
  await expect(page.locator(`[data-photo-tile="${photoId}"]`)).toBeFocused();
  // The album card on the Gallery shows the chosen cover.
  await openPage(page, "/gallery");
  const cover = page
    .getByTestId("album-tile")
    .filter({ hasText: "Track days 2025" })
    .locator("img");
  await expect(cover).toHaveAttribute(
    "src",
    new RegExp(`/photos/${photoId}/content\\?size=thumb$`)
  );
});

test("the viewer keeps focus and the arrow keys at the first and last photo", async ({ page }) => {
  // M11b follow-up: the end buttons were `disabled`, so a focused Next button dropped focus to the
  // page at the last photo and ←/→ stopped working. Now they are aria-disabled and the viewer takes
  // focus when it opens.
  await gotoGallery(page);
  await page.getByTestId("album-tile").filter({ hasText: "Track days 2025" }).click();
  await expect(tiles(page)).toHaveCount(4);
  await tiles(page).last().click();
  const viewer = page.getByTestId("photo-viewer");
  const position = viewer.getByTestId("viewer-position");
  const focusInViewer = () =>
    viewer.evaluate((element) => element.contains(document.activeElement));
  await expect(viewer).toBeFocused();
  await expect(position).toHaveText("4 of 4");
  const previous = viewer.getByRole("button", { name: "Previous photo" });
  const next = viewer.getByRole("button", { name: "Next photo" });
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("ArrowRight");
  await expect(position).toHaveText("4 of 4");
  expect(await focusInViewer()).toBe(true);
  await page.keyboard.press("ArrowLeft");
  await expect(position).toHaveText("3 of 4");
  expect(await focusInViewer()).toBe(true);

  // Onto the last photo with the button: it stays focused (dimmed), activation is ignored.
  await next.click();
  await expect(position).toHaveText("4 of 4");
  await expect(next).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(position).toHaveText("4 of 4");
  await page.keyboard.press("ArrowRight");
  await expect(position).toHaveText("4 of 4");
  await page.keyboard.press("ArrowLeft");
  await expect(position).toHaveText("3 of 4");
  expect(await focusInViewer()).toBe(true);

  // The same at the first photo.
  for (const expected of ["2 of 4", "1 of 4"]) {
    await previous.click();
    await expect(position).toHaveText(expected);
  }
  await expect(previous).toHaveAttribute("aria-disabled", "true");
  await expect(previous).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(position).toHaveText("1 of 4");
  await page.keyboard.press("ArrowRight");
  await expect(position).toHaveText("2 of 4");
  expect(await focusInViewer()).toBe(true);
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
});

test("deletes photos from the viewer and in bulk; deleting an album keeps its photos", async ({
  page
}) => {
  await gotoGallery(page);
  await expect(page.getByRole("heading", { name: "All photos (6)" })).toBeVisible();
  // Bulk delete with a count confirmation.
  await page.getByRole("button", { name: "Select" }).click();
  await tiles(page).nth(0).click();
  await tiles(page).nth(1).click();
  const toolbar = page.getByTestId("selection-toolbar");
  await toolbar.getByRole("button", { name: "Delete 2 photos" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Delete 2 photos" });
  await expect(confirm).toContainText("Delete 2 photos? They're removed from all albums.");
  await settled(page, () => confirm.getByRole("button", { name: "Delete 2 photos" }).click());
  await expect(confirm).toBeHidden();
  await expect(page.getByTestId("gallery-status")).toContainText("2 photos were deleted.");
  await expect(page.getByRole("heading", { name: "All photos (4)" })).toBeVisible();
  await toolbar.getByRole("button", { name: "Cancel" }).click();

  // Delete one photo from the viewer.
  await tiles(page).first().click();
  const viewer = page.getByTestId("photo-viewer");
  await viewer.getByRole("button", { name: "Delete photo" }).click();
  const single = page.getByRole("alertdialog", { name: "Delete photo" });
  await expect(single).toContainText("Delete this photo? It's removed from all albums.");
  await settled(page, () => single.getByRole("button", { name: "Delete photo" }).click());
  // The viewer moves on to the next photo; the page behind it is inert while it is open.
  await expect(viewer.getByTestId("viewer-position")).toHaveText("1 of 3");
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(page.getByRole("heading", { name: "All photos (3)" })).toBeVisible();

  // Deleting the album keeps its photos.
  await page.getByTestId("album-tile").filter({ hasText: "Track days 2025" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Track days 2025" })).toBeVisible();
  await page.getByRole("button", { name: "Delete album" }).click();
  const deleteAlbum = page.getByRole("alertdialog", { name: "Delete album" });
  await expect(deleteAlbum).toContainText(
    'Delete the album "Track days 2025"? The photos stay in your gallery.'
  );
  await deleteAlbum.getByRole("button", { name: "Delete album" }).click();
  await expect(page).toHaveURL(/\/gallery$/);
  await expect(page.getByRole("heading", { name: "Albums (1)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "All photos (3)" })).toBeVisible();
});

test("refuses another owner's photos and anonymous requests through the API", async ({
  page,
  browser
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The API checks run once.");
  await gotoGallery(page);
  const origin = new URL(page.url()).origin;
  const vehicles = await page.request.get("/api/v1/vehicles");
  const vehicleId = ((await vehicles.json()) as { data: Array<{ id: string }> }).data[0]?.id ?? "";
  const own = await page.request.get(`/api/v1/vehicles/${vehicleId}/gallery`);
  const ownPhoto = ((await own.json()) as { data: { photos: Array<{ id: string }> } }).data
    .photos[0]?.id;
  expect(ownPhoto).toBeTruthy();

  const other = await browser.newContext({
    baseURL: origin,
    storageState: { cookies: [], origins: [] }
  });
  const otherPage = await other.newPage();
  await signIn(otherPage, accountEmail("m10b-other", testInfo));
  const otherVehicleId =
    (
      (await (await otherPage.request.get("/api/v1/vehicles")).json()) as {
        data: Array<{ id: string }>;
      }
    ).data[0]?.id ?? "";
  const uploaded = await otherPage.request.post(
    `/api/v1/vehicles/${otherVehicleId}/gallery/photos`,
    {
      headers: { origin },
      multipart: {
        file: {
          name: "other.png",
          mimeType: "image/png",
          buffer: Buffer.from(await syntheticPng(64, 48))
        }
      }
    }
  );
  expect(uploaded.status()).toBe(201);
  const otherPhoto = ((await uploaded.json()) as { data: { id: string } }).data.id;
  await other.close();

  // Another owner's vehicle, photo and content are simply not found.
  for (const path of [
    `/api/v1/vehicles/${otherVehicleId}/gallery`,
    `/api/v1/vehicles/${otherVehicleId}/gallery/photos/${otherPhoto}/content?size=thumb`,
    `/api/v1/vehicles/${vehicleId}/gallery/photos/${otherPhoto}/content?size=full`
  ])
    expect((await page.request.get(path)).status(), path).toBe(404);
  const forged = await page.request.post(`/api/v1/vehicles/${vehicleId}/gallery/photos/delete`, {
    headers: { origin, "content-type": "application/json" },
    data: { photoIds: [otherPhoto] }
  });
  expect(forged.status()).toBe(400);
  // Anonymous requests answer 401 before any work.
  const anonymous = await browser.newContext({
    baseURL: origin,
    storageState: { cookies: [], origins: [] }
  });
  const content = await anonymous.request.get(
    `/api/v1/vehicles/${vehicleId}/gallery/photos/${ownPhoto}/content?size=thumb`
  );
  expect(content.status()).toBe(401);
  await anonymous.close();
});

test("the viewer shows the town with a pin and a blurred photo background", async ({
  page
}, testInfo) => {
  // Two synthetic photos uploaded through the API: a portrait taken at Tartu town hall (a public
  // town-centre position) and a landscape without GPS. Dated 2 and 1 Jan 2026 so they sit next to
  // each other in the grid, portrait first.
  await gotoGallery(page);
  const origin = new URL(page.url()).origin;
  const vehicles = await page.request.get("/api/v1/vehicles");
  const vehicleId = ((await vehicles.json()) as { data: Array<{ id: string }> }).data[0]?.id ?? "";
  const uploadPhoto = async (name: string, bytes: Uint8Array) => {
    const response = await page.request.post(`/api/v1/vehicles/${vehicleId}/gallery/photos`, {
      headers: { origin },
      multipart: { file: { name, mimeType: "image/jpeg", buffer: Buffer.from(bytes) } }
    });
    expect(response.status()).toBe(201);
    return (
      (await response.json()) as {
        data: { id: string; place: { name: string; countryCode: string } | null };
      }
    ).data;
  };
  const portrait = await uploadPhoto(
    "Portrait.jpg",
    await syntheticJpegWithExifDates({
      dateTimeOriginal: "2026:01:02 12:00:00",
      gps: { latitude: 58.38, longitude: 26.722 },
      width: 600,
      height: 900,
      colour: { r: 220, g: 120, b: 30 }
    })
  );
  const landscape = await uploadPhoto(
    "Landscape.jpg",
    await syntheticJpegWithExifDates({
      dateTimeOriginal: "2026:01:01 12:00:00",
      gps: false,
      width: 1200,
      height: 600,
      colour: { r: 30, g: 150, b: 220 }
    })
  );
  expect(portrait.place).toEqual({ name: "Tartu", countryCode: "EE" });
  expect(landscape.place).toBeNull();

  await openPage(page, "/gallery");
  await expectThumbnailsLoaded(page);
  // The backdrop reuses the thumbnail the grid already loaded: count thumbnail requests from here.
  const thumbnailRequests: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (
      url.includes("content?size=thumb") &&
      (url.includes(portrait.id) || url.includes(landscape.id))
    )
      thumbnailRequests.push(url);
  });

  const viewer = page.getByTestId("photo-viewer");
  await page.locator(`[data-photo-tile="${portrait.id}"]`).click();
  await expect(viewer).toBeVisible();
  await expect(viewer.getByTestId("viewer-date")).toHaveText("Taken 2 Jan 2026");

  // The place line: directly under the title, above the counter, pin and text in one colour.
  const place = viewer.getByTestId("viewer-place");
  await expect(place).toHaveText("Location: Tartu, Estonia");
  await expect(place.getByText("Tartu, Estonia")).toBeVisible();
  const line = await place.evaluate((element) => {
    const icon = element.querySelector("svg");
    const path = icon?.querySelector("path");
    const text = element.querySelector("span");
    const box = icon?.getBoundingClientRect();
    const title = document.querySelector('[data-testid="viewer-date"]');
    const counter = document.querySelector('[data-testid="viewer-position"]');
    return {
      iconWidth: box?.width ?? 0,
      iconHeight: box?.height ?? 0,
      iconHidden: icon?.getAttribute("aria-hidden"),
      iconColour: icon ? getComputedStyle(icon).color : "",
      fill: path ? getComputedStyle(path).fill : "",
      textColour: text ? getComputedStyle(text).color : "",
      afterTitle: title?.nextElementSibling === element,
      beforeCounter: element.nextElementSibling === counter
    };
  });
  expect(line).toMatchObject({
    iconWidth: 16,
    iconHeight: 16,
    iconHidden: "true",
    afterTitle: true,
    beforeCounter: true
  });
  expect(line.iconColour).toBe(line.textColour);
  expect(line.fill).toBe(line.textColour);

  /** The blurred thumbnail fills (and overhangs) the clipped image area behind the photo. */
  async function expectBackdrop(photo: { id: string }, orientation: "portrait" | "landscape") {
    const area = viewer.getByTestId("viewer-image-area");
    const backdrop = viewer.getByTestId("viewer-backdrop");
    await expect(backdrop).toHaveAttribute("aria-hidden", "true");
    const image = backdrop.locator("img");
    await expect(image).toHaveAttribute("alt", "");
    await expect(image).toHaveAttribute(
      "src",
      new RegExp(`/photos/${photo.id}/content\\?size=thumb$`)
    );
    await expect
      .poll(() =>
        image.evaluate(
          (element) =>
            (element as HTMLImageElement).complete && (element as HTMLImageElement).naturalWidth > 0
        )
      )
      .toBe(true);
    await expect(viewer.getByTestId("viewer-image")).toHaveAttribute(
      "src",
      new RegExp(`/photos/${photo.id}/content\\?size=full$`)
    );
    const geometry = await area.evaluate((element) => {
      const backdropElement = element.querySelector('[data-testid="viewer-backdrop"]');
      const backdropImage = backdropElement?.querySelector("img");
      const photoImage = element.querySelector('[data-testid="viewer-image"]');
      const rect = (target: Element | null | undefined) => {
        const box = target?.getBoundingClientRect();
        return box
          ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom }
          : { left: 0, top: 0, right: 0, bottom: 0 };
      };
      const style = backdropImage ? getComputedStyle(backdropImage) : null;
      return {
        area: rect(element),
        backdrop: rect(backdropElement),
        photo: rect(photoImage),
        overflow: getComputedStyle(element).overflow,
        isolation: getComputedStyle(element).isolation,
        areaBackground: getComputedStyle(element).backgroundColor,
        zIndex: backdropElement ? getComputedStyle(backdropElement).zIndex : "",
        filter: style?.filter ?? "",
        objectFit: style?.objectFit ?? "",
        scale: style?.scale ?? "",
        photoFit: photoImage ? getComputedStyle(photoImage).objectFit : ""
      };
    });
    expect(geometry.overflow).toBe("hidden");
    expect(geometry.isolation).toBe("isolate");
    expect(geometry.areaBackground).toBe("rgb(0, 0, 0)");
    expect(geometry.zIndex).toBe("-10");
    expect(geometry.filter).toBe("blur(40px) saturate(1.4) brightness(0.38)");
    expect(geometry.objectFit).toBe("cover");
    expect(geometry.photoFit).toBe("contain");
    expect(geometry.scale).toBe("1.1");
    // The backdrop overhangs every edge of the area by its 80 px bleed.
    expect(geometry.backdrop.left).toBeLessThanOrEqual(geometry.area.left - 79);
    expect(geometry.backdrop.top).toBeLessThanOrEqual(geometry.area.top - 79);
    expect(geometry.backdrop.right).toBeGreaterThanOrEqual(geometry.area.right + 79);
    expect(geometry.backdrop.bottom).toBeGreaterThanOrEqual(geometry.area.bottom + 79);
    // The photo is letterboxed: the backdrop shows beside (portrait) or above/below (landscape).
    const photoWidth = geometry.photo.right - geometry.photo.left;
    const photoHeight = geometry.photo.bottom - geometry.photo.top;
    const areaWidth = geometry.area.right - geometry.area.left;
    const areaHeight = geometry.area.bottom - geometry.area.top;
    if (orientation === "portrait") expect(photoWidth).toBeLessThan(areaWidth - 40);
    else expect(photoHeight).toBeLessThan(areaHeight - 40);
  }

  /**
   * The owner's case (8 Dec 2026): the place line made the phone viewer scroll. Without a caption
   * or album the panel stays under its 60% cap, so it takes its content height and the image area
   * the rest; the viewer itself does not scroll.
   */
  async function expectPhoneViewerFitsContent(name: string) {
    const fit = await expectPhoneViewerFits(viewer, name);
    expect(fit.panelScrollHeight, name).toBeLessThan(0.6 * fit.screenHeight);
    expect(Math.abs(fit.panel.height - fit.panelScrollHeight), name).toBeLessThanOrEqual(1);
  }

  // Desktop checks the backdrop behind the portrait, phones behind the landscape (both are
  // letterboxed in both layouts; each project covers the case the owner named).
  if (testInfo.project.name === "desktop") {
    await expectBackdrop(portrait, "portrait");
    await reviewScreenshot(page, `m10b-viewer-place-${testInfo.project.name}`, {
      fullPage: false
    });
  } else {
    await expectPhoneViewerFitsContent("place line");
    await reviewScreenshot(page, `m10b-viewer-place-${testInfo.project.name}`, {
      fullPage: false
    });
  }

  // The next photo has no place: the line is omitted, the counter follows the title.
  await page.keyboard.press("ArrowRight");
  await expect(viewer.getByTestId("viewer-date")).toHaveText("Taken 1 Jan 2026");
  await expect(viewer.getByTestId("viewer-place")).toHaveCount(0);
  expect(
    await viewer
      .getByTestId("viewer-date")
      .evaluate(
        (title) =>
          title.nextElementSibling === document.querySelector('[data-testid="viewer-position"]')
      )
  ).toBe(true);
  if (testInfo.project.name !== "desktop") await expectBackdrop(landscape, "landscape");
  await reviewScreenshot(page, `m10b-viewer-backdrop-${testInfo.project.name}`, {
    fullPage: false
  });
  // Neither backdrop asked the server for the thumbnail again.
  expect(thumbnailRequests).toEqual([]);

  // No horizontal overflow at 320 px with the place line shown.
  await page.keyboard.press("ArrowLeft");
  await expect(viewer.getByTestId("viewer-place")).toBeVisible();
  const original = page.viewportSize();
  if (!original) throw new Error("No viewport.");
  await page.setViewportSize({ width: 320, height: original.height });
  await expectNoHorizontalOverflow(page, "320px viewer");
  expect(await viewer.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const placeBox = await viewer.getByTestId("viewer-place").boundingBox();
  expect((placeBox?.x ?? 0) + (placeBox?.width ?? 0)).toBeLessThanOrEqual(320);
  if (testInfo.project.name === "mobile") await expectPhoneViewerFitsContent("320px place line");
  await reviewScreenshot(page, `m10b-viewer-place-320-${testInfo.project.name}`, {
    fullPage: false
  });
  await page.setViewportSize(original);
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
});

test("the phone viewer never scrolls: a tall info panel shrinks the image area instead", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "The phone layout (below md) only.");
  // Two synthetic photos, one with a place and one without, each with a 200-character caption and
  // three albums: the tallest ordinary info panel. Dated 2 and 1 Feb 2026, the newest in the grid.
  await gotoGallery(page);
  const origin = new URL(page.url()).origin;
  const vehicles = await page.request.get("/api/v1/vehicles");
  const vehicleId = ((await vehicles.json()) as { data: Array<{ id: string }> }).data[0]?.id ?? "";
  const api = `/api/v1/vehicles/${vehicleId}/gallery`;
  const caption =
    "Coastal road at dawn after a fresh wash, winter tyres still on and the heater running. "
      .repeat(3)
      .slice(0, 199)
      .trimEnd()
      .padEnd(200, ".");
  expect(caption).toHaveLength(200);
  const uploadPhoto = async (name: string, bytes: Uint8Array) => {
    const response = await page.request.post(`${api}/photos`, {
      headers: { origin },
      multipart: { file: { name, mimeType: "image/jpeg", buffer: Buffer.from(bytes) } }
    });
    expect(response.status()).toBe(201);
    const photo = ((await response.json()) as { data: { id: string; place: unknown } }).data;
    const captioned = await page.request.patch(`${api}/photos/${photo.id}`, {
      headers: { origin },
      data: { caption }
    });
    expect(captioned.status()).toBe(200);
    return photo;
  };
  const withPlace = await uploadPhoto(
    "Long-place.jpg",
    await syntheticJpegWithExifDates({
      dateTimeOriginal: "2026:02:02 12:00:00",
      gps: { latitude: 58.38, longitude: 26.722 },
      width: 600,
      height: 900,
      colour: { r: 120, g: 200, b: 60 }
    })
  );
  const withoutPlace = await uploadPhoto(
    "Long-no-place.jpg",
    await syntheticJpegWithExifDates({
      dateTimeOriginal: "2026:02:01 12:00:00",
      gps: false,
      width: 1200,
      height: 600,
      colour: { r: 200, g: 60, b: 160 }
    })
  );
  expect(withPlace.place).not.toBeNull();
  expect(withoutPlace.place).toBeNull();
  const albumNames = ["Coastal drives 2026", "Winter maintenance", "Detailing days"];
  for (const name of albumNames) {
    const created = await page.request.post(`${api}/albums`, {
      headers: { origin },
      data: { name }
    });
    expect(created.status()).toBe(201);
    const albumId = ((await created.json()) as { data: { id: string } }).data.id;
    const added = await page.request.post(`${api}/albums/${albumId}/photos`, {
      headers: { origin },
      data: { photoIds: [withPlace.id, withoutPlace.id] }
    });
    expect(added.ok()).toBe(true);
  }

  await openPage(page, "/gallery");
  await expectThumbnailsLoaded(page);
  const viewer = page.getByTestId("photo-viewer");
  const size = page.viewportSize();
  if (!size) throw new Error("No viewport.");
  const original = size;

  /** At the project width and 320 px (at 844 px the panel reaches its 60% cap here). */
  async function expectViewerFits(label: string) {
    await expect(viewer.getByTestId("viewer-caption")).toHaveText(caption);
    await expect(viewer.getByTestId("viewer-albums").getByRole("listitem")).toHaveCount(3);
    await expect
      .poll(() =>
        viewer
          .getByTestId("viewer-image")
          .evaluate(
            (element) =>
              (element as HTMLImageElement).complete &&
              (element as HTMLImageElement).naturalWidth > 0
          )
      )
      .toBe(true);
    for (const width of [original.width, 320]) {
      await page.setViewportSize({ width, height: original.height });
      await expectPhoneViewerFits(viewer, `${width}px ${label}`);
      // The screenshot shows the panel as it opens (the check above scrolled it to the actions).
      await viewer.getByTestId("viewer-panel").evaluate((panel) => panel.scrollTo(0, 0));
      await reviewScreenshot(
        page,
        `m10b-viewer-${label}-${width === original.width ? testInfo.project.name : width}`,
        { fullPage: false }
      );
    }
    await page.setViewportSize(original);
  }

  await page.locator(`[data-photo-tile="${withPlace.id}"]`).click();
  await expect(viewer).toBeVisible();
  await expect(viewer.getByTestId("viewer-date")).toHaveText("Taken 2 Feb 2026");
  await expect(viewer.getByTestId("viewer-place")).toBeVisible();
  await expectViewerFits("long-place");

  await page.keyboard.press("ArrowRight");
  await expect(viewer.getByTestId("viewer-date")).toHaveText("Taken 1 Feb 2026");
  await expect(viewer.getByTestId("viewer-place")).toHaveCount(0);
  await expectViewerFits("long");

  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
});
