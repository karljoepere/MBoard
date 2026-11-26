import { expect, test } from "@playwright/test";

import { accountEmail, signIn } from "./helpers";

const routes = [
  ["/", "Overview"],
  ["/maintenance", "Maintenance"],
  ["/history", "History"],
  ["/wheels-tires", "Wheels & Tires"],
  ["/fuel-consumption", "Fuel & Consumption"],
  ["/statistics-expenses", "Statistics & Expenses"],
  ["/modifications", "Modifications"],
  ["/track-days", "Track Days"],
  ["/factory-specification", "Factory Specification"],
  ["/gallery", "Gallery"],
  ["/settings", "Settings"]
] as const;

test("anonymous dashboard access is denied", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
});

test("all eleven approved routes render after login", async ({ page }, testInfo) => {
  await signIn(page, accountEmail("shell", testInfo));
  for (const [path, title] of routes) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  }
  await expect(page.getByRole("link", { name: "Diagnostics", exact: true })).toHaveCount(0);
});

test("the Diagnostics route does not exist", async ({ page }) => {
  const response = await page.goto("/diagnostics");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "Route not found" })).toBeVisible();
});

test("mobile navigation changes routes and closes dialogs", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "Mobile-only behavior");
  await signIn(page, accountEmail("shell", testInfo));
  const mobileNavigation = page.getByRole("navigation", { name: "Mobile navigation" });
  await mobileNavigation.getByRole("link", { name: "Maintenance" }).click();
  await expect(page).toHaveURL(/\/maintenance$/);
  await mobileNavigation.getByRole("link", { name: "History" }).click();
  await expect(page).toHaveURL(/\/history$/);
  await page.getByRole("button", { name: "Open quick actions" }).click();
  const quickActions = page.getByRole("dialog");
  await expect(quickActions.getByRole("button", { name: /Log maintenance/ })).toBeDisabled();
  await quickActions.getByRole("button", { name: "Close" }).click();
  await expect(quickActions).toBeHidden();
  await page.getByRole("button", { name: "Open more navigation" }).click();
  const moreNavigation = page.getByRole("dialog");
  await moreNavigation.getByRole("link", { name: "Gallery" }).click();
  await expect(page).toHaveURL(/\/gallery$/);
  await expect(moreNavigation).toBeHidden();
});

test("Overview has no horizontal overflow and keeps primary metrics responsive", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("shell", testInfo));
  const viewports = [
    { height: 720, width: 320 },
    { height: 844, width: 390 },
    { height: 900, width: 1440 }
  ] as const;
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const dimensions = await page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth
    }));
    expect(dimensions.scrollWidth, `${viewport.width}px viewport overflowed`).toBeLessThanOrEqual(
      dimensions.clientWidth
    );
    const cards = page.getByTestId("primary-metrics").locator(":scope > section");
    await expect(cards).toHaveCount(4);
    const boxes = await cards.evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { x: rect.x, y: rect.y };
      })
    );
    if (viewport.width >= 1024) expect(new Set(boxes.map(({ y }) => Math.round(y))).size).toBe(1);
    else {
      expect(Math.round(boxes[0]?.y ?? -1)).toBe(Math.round(boxes[1]?.y ?? -2));
      expect(Math.round(boxes[2]?.y ?? -1)).toBe(Math.round(boxes[3]?.y ?? -2));
      expect((boxes[2]?.y ?? 0) > (boxes[0]?.y ?? 0)).toBe(true);
    }
  }
});
