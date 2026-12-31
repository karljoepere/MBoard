import { join } from "node:path";

import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "@playwright/test";

export const e2ePassword = "E2E-synthetic-password-123";

export function accountEmail(
  kind:
    | "m5-actions"
    | "m5-attacker"
    | "m5b-attachments"
    | "m5b-attacker"
    | "m5b-messages"
    | "m5b-quota"
    | "m5b-victim"
    | "m5c-forms"
    | "m5c-history"
    | "m5d"
    | "m5d-other"
    | "m6"
    | "m6-other"
    | "m7"
    | "m8"
    | "m8-empty"
    | "m9"
    | "m9-other"
    | "m10a"
    | "m10b"
    | "m10b-other"
    | "m12d"
    | "m12f"
    | "m12h"
    | "m12h-long"
    | "m12i"
    | "m12g-admin"
    | "m11a"
    | "m11a-admin"
    | "m11a-idle"
    | "m11a-password"
    | "m11b"
    | "m12b"
    | "m12b-nav"
    | "m12c"
    | "m12c-admin"
    | "m12c-shots"
    | "focus"
    | "next-service"
    | "m5-history"
    | "m5-maintenance"
    | "m5-victim"
    | "m5-vin"
    | "isolation-attacker"
    | "isolation-owner"
    | "odometer"
    | "overview-disconnected"
    | "overview-empty"
    | "overview-manual"
    | "overview-mock"
    | "security"
    | "sessions"
    | "shell"
    | "workflow",
  testInfo: TestInfo
): string {
  return `e2e-${kind}-${testInfo.project.name}@example.invalid`;
}

/**
 * The layout of a project: the WebKit projects (`desktop-webkit`, `mobile-webkit`, M12h) have the
 * sizes and expectations of their Chromium counterparts, but their own accounts.
 */
export function layoutOf(testInfo: TestInfo): string {
  return testInfo.project.name.split("-")[0] ?? "";
}

/** A cold `next dev` server may compile a route for this long on the first request. */
const COLD_START_TIMEOUT = 60_000;

/**
 * Waits until React has hydrated the current document: the root layout's `HydrationMarker` sets
 * `data-hydrated="true"` on `<html>` after hydration. A full load (`goto`, `reload`) fires its
 * `load` event before Next has loaded and hydrated the page's client components, so a click in
 * between lands on server-rendered HTML without handlers and is silently lost.
 */
export async function waitForInteractive(page: Page): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true", {
    timeout: COLD_START_TIMEOUT
  });
}

/**
 * Per-test budget for a few genuinely long end-to-end flows (each such test states why). The
 * global 30 s test timeout stays for everything else.
 */
export const LONG_FLOW_TIMEOUT = 60_000;

/** Opens an application page with a full load and waits until it is interactive. */
export async function openPage(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await waitForInteractive(page);
}

/**
 * Opens a page right after a save. When the refresh after the save is still loading, leaving stops
 * it, Next then loads the old page again, and WebKit gives up the new navigation for it. Only that
 * interruption is tried once more; every other error counts.
 */
export async function goTo(page: Page, url: string): Promise<void> {
  try {
    await page.goto(url);
  } catch (error) {
    if (!String(error).includes("is interrupted by another navigation")) throw error;
    await page.waitForLoadState("load");
    await page.goto(url);
  }
  await waitForInteractive(page);
}

/** Reloads the current page and waits until it is interactive again. */
export async function reloadPage(page: Page): Promise<void> {
  await page.reload();
  await waitForInteractive(page);
}

/**
 * Review screenshots for the owner's visual review are opt-in: they are written as
 * `test-results/review-<name>.png` only when `MBOARD_REVIEW_SCREENSHOTS=1`. Default runs write
 * none; Playwright's own failure screenshots and traces are configured separately.
 */
export async function reviewScreenshot(
  page: Page,
  name: string,
  options: { fullPage?: boolean } = {}
): Promise<void> {
  if (process.env.MBOARD_REVIEW_SCREENSHOTS !== "1") return;
  await page.screenshot({
    animations: "disabled",
    fullPage: options.fullPage ?? true,
    path: join(test.info().project.outputDir, `review-${name}.png`)
  });
}

/**
 * Signs in once the application is actually ready: the login form enables its submit button only
 * after hydration (its readiness signal), and the helper then waits for the expected navigation
 * to the Overview and its page heading instead of sleeping for a fixed time.
 */
export async function signIn(
  page: Page,
  email: string,
  password: string = e2ePassword
): Promise<void> {
  await page.goto("/login");
  const form = page.locator("form[data-ready]");
  // Credentials must never be submittable into a URL, even by a native form submit.
  await expect(form).toHaveAttribute("method", "post");
  await expect(form).toHaveAttribute("data-ready", "true", { timeout: COLD_START_TIMEOUT });
  const submit = page.getByRole("button", { name: "Sign in" });
  await expect(submit).toBeEnabled({ timeout: COLD_START_TIMEOUT });
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await submit.click();
  await expect(page).toHaveURL(/\/$/, { timeout: COLD_START_TIMEOUT });
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({
    timeout: COLD_START_TIMEOUT
  });
}

/**
 * The secondary grid holds exactly the given cards in order: two columns from the 1024 px desktop
 * breakpoint, one column below it. Cards sharing a desktop row have equal heights with their
 * content aligned to the top; in one column every card is alone in its row (natural height).
 */
export async function expectSecondaryGrid(page: Page, testInfo: TestInfo, cardIds: string[]) {
  const grid = page.getByTestId("overview-secondary");
  const cards = grid.locator(":scope > section");
  await expect(cards).toHaveCount(cardIds.length);
  expect(
    await cards.evaluateAll((elements) => elements.map((element) => element.dataset.testid))
  ).toEqual(cardIds);
  const columns = await grid.evaluate(
    (element) => getComputedStyle(element).gridTemplateColumns.split(" ").filter(Boolean).length
  );
  const desktop = testInfo.project.name === "desktop";
  expect(columns).toBe(desktop ? 2 : 1);
  const boxes = await cards.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      const heading = element.querySelector("h2")?.getBoundingClientRect();
      return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        height: Math.round(rect.height),
        headingOffset: Math.round((heading?.y ?? rect.y) - rect.y)
      };
    })
  );
  const rows = new Map<number, typeof boxes>();
  for (const box of boxes) rows.set(box.y, [...(rows.get(box.y) ?? []), box]);
  if (desktop) {
    // M6 follow-up: Recent history spans the full width on its own row; the other cards pair up.
    const history = cardIds.includes("overview-history");
    const paired = cardIds.length - Number(history);
    expect(rows.size).toBe(Math.ceil(paired / 2) + Number(history));
    if (history) {
      const gridWidth = Math.round((await grid.boundingBox())?.width ?? 0);
      const historyWidth = Math.round(
        (await grid.getByTestId("overview-history").boundingBox())?.width ?? 0
      );
      expect(Math.abs(historyWidth - gridWidth)).toBeLessThanOrEqual(1);
    }
    for (const row of rows.values()) {
      if (row.length < 2) continue;
      const [left, right] = row;
      expect((right?.x ?? 0) > (left?.x ?? 0)).toBe(true);
      expect(Math.abs((left?.height ?? 0) - (right?.height ?? -10))).toBeLessThanOrEqual(1);
      // Content stays at the top of a stretched card.
      expect(left?.headingOffset).toBe(right?.headingOffset);
    }
  } else {
    expect(rows.size).toBe(cardIds.length);
    expect(new Set(boxes.map(({ x }) => x)).size).toBe(1);
  }
}

/**
 * Two page actions (History, Maintenance). Below 1024 px they form one row of two equal-width
 * columns filling the action row (including at 320 px, without clipped labels); from 1024 px they
 * keep their unchanged content-width row.
 */
export async function expectPageActionRow(page: Page, testInfo: TestInfo, names: [string, string]) {
  const row = page.getByTestId("page-actions");
  const measure = async () => {
    const container = await row.boundingBox();
    const buttons = [];
    for (const name of names) {
      const button = row.getByRole("button", { name, exact: true });
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      const clipped = await button.evaluate((element) => element.scrollWidth > element.clientWidth);
      buttons.push({ box, clipped });
    }
    return { container, buttons };
  };
  const expectEqualColumns = async (label: string) => {
    const { container, buttons } = await measure();
    const [first, second] = buttons;
    const left = container?.x ?? 0;
    const right = left + (container?.width ?? 0);
    expect(Math.round(first?.box?.y ?? -1), label).toBe(Math.round(second?.box?.y ?? -2));
    expect(
      Math.abs((first?.box?.width ?? 0) - (second?.box?.width ?? -10)),
      label
    ).toBeLessThanOrEqual(1);
    expect(Math.abs((first?.box?.x ?? -10) - left), label).toBeLessThanOrEqual(1);
    expect(
      Math.abs((second?.box?.x ?? 0) + (second?.box?.width ?? 0) - right),
      label
    ).toBeLessThanOrEqual(1);
    for (const button of buttons) expect(button.clipped, label).toBe(false);
  };
  if (testInfo.project.name === "desktop") {
    const { container, buttons } = await measure();
    const [first, second] = buttons;
    expect(Math.round(first?.box?.y ?? -1)).toBe(Math.round(second?.box?.y ?? -2));
    // Unchanged desktop row: content-width buttons that do not fill the row.
    for (const button of buttons)
      expect(button.box?.width ?? 0).toBeLessThan((container?.width ?? 0) / 4);
    return;
  }
  await expectEqualColumns(testInfo.project.name);
  const original = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 720 });
  await expectEqualColumns("320px");
  if (original) await page.setViewportSize(original);
}

/** The number of card columns: distinct left edges of the visible cards (M11b follow-up). */
export async function columnCount(cards: Locator): Promise<number> {
  const lefts = await cards.evaluateAll((elements) =>
    elements
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0)
      .map((box) => Math.round(box.left))
  );
  return new Set(lefts).size;
}

/**
 * Cards in flowing columns (the factory fact groups, M11b follow-up): `columns` distinct left
 * edges; every card ends at its own content (a card stretched to a taller neighbour's row would
 * hold empty space inside it); and in each column every card starts at most one gap below the
 * card above it. The gap is measured between the columns, so no font-dependent constant is
 * assumed.
 */
export async function expectFlowingColumns(cards: Locator, columns: number): Promise<void> {
  const boxes = await cards.evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const contentBottom = Math.max(
        ...[...element.children].map((child) => child.getBoundingClientRect().bottom)
      );
      return {
        left: Math.round(box.left),
        right: box.right,
        top: box.top,
        bottom: box.bottom,
        // Space between the last child and the card's padding edge.
        slack:
          box.bottom -
          parseFloat(style.borderBottomWidth) -
          parseFloat(style.paddingBottom) -
          contentBottom
      };
    })
  );
  for (const { slack } of boxes) expect(slack, "empty space inside a card").toBeLessThanOrEqual(1);
  const byColumn = new Map<number, typeof boxes>();
  for (const box of boxes) byColumn.set(box.left, [...(byColumn.get(box.left) ?? []), box]);
  expect(byColumn.size, "columns").toBe(columns);
  const lefts = [...byColumn.keys()].sort((a, b) => a - b);
  const first = byColumn.get(lefts[0] ?? 0) ?? [];
  // Between the columns, or (one column) the smallest space between two stacked cards.
  const gap =
    lefts.length > 1
      ? (lefts[1] ?? 0) - Math.max(...first.map(({ right }) => right))
      : Math.min(
          ...first
            .sort((a, b) => a.top - b.top)
            .slice(1)
            .map((box, index) => box.top - (first[index]?.bottom ?? 0))
        );
  expect(gap, "gap").toBeGreaterThan(0);
  for (const column of byColumn.values()) {
    const stacked = [...column].sort((a, b) => a.top - b.top);
    for (let index = 1; index < stacked.length; index += 1) {
      const space = (stacked[index]?.top ?? 0) - (stacked[index - 1]?.bottom ?? 0);
      expect(space, "space above a card").toBeGreaterThanOrEqual(-1);
      expect(space, "space above a card").toBeLessThanOrEqual(gap + 1);
    }
  }
}

/**
 * M12d §8: every page-level "Add …" button carries the Plus icon, Log maintenance the wrench of
 * the Maintenance navigation item. One icon each, hidden from assistive technology.
 */
export async function expectActionIcons(
  page: Page,
  icons: Readonly<Record<string, "plus" | "wrench">>
) {
  const row = page.getByTestId("page-actions");
  for (const [name, icon] of Object.entries(icons)) {
    const button = row.getByRole("button", { name, exact: true });
    await expect(button.locator("svg"), name).toHaveCount(1);
    await expect(button.locator(`svg.lucide-${icon}`), name).toHaveAttribute("aria-hidden", "true");
  }
}

/**
 * M12c follow-up: a page's single add button in the shared page-action row (Fuel, Expenses). It
 * sits below the title, carries an icon, fills the row on phones and tablets, and from the
 * desktop breakpoint keeps its content width at the row's left edge.
 */
export async function expectSingleAddAction(
  page: Page,
  testInfo: TestInfo,
  rowTestId: string,
  name: string
) {
  const row = page.getByTestId(rowTestId);
  const button = row.getByRole("button", { name, exact: true });
  await expect(button).toBeVisible();
  await expect(button.locator("svg")).toHaveCount(1);
  const title = await page.getByRole("heading", { level: 1 }).first().boundingBox();
  const rowBox = await row.boundingBox();
  const box = await button.boundingBox();
  expect(box?.y ?? 0).toBeGreaterThan((title?.y ?? 0) + (title?.height ?? 0) - 1);
  expect(Math.abs((box?.x ?? -10) - (rowBox?.x ?? 0))).toBeLessThanOrEqual(1);
  if (layoutOf(testInfo) === "desktop")
    expect(box?.width ?? 0).toBeLessThan((rowBox?.width ?? 0) / 4);
  else expect(Math.abs((box?.width ?? 0) - (rowBox?.width ?? -10))).toBeLessThanOrEqual(1);
}
