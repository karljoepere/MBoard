import { expect, test } from "./fixtures";

import { accountEmail, openPage, signIn } from "./helpers";

const routes = [
  ["/", "Overview"],
  ["/maintenance", "Maintenance"],
  ["/history", "History"],
  ["/wheels-tires", "Wheels & Tires"],
  // M7: the page title and the navigation label are "Fuel" (route unchanged).
  ["/fuel-consumption", "Fuel"],
  // M8: the page title and the navigation label are "Expenses" (route unchanged).
  ["/statistics-expenses", "Expenses"],
  ["/modifications", "Modifications"],
  ["/factory-specification", "Factory Specification"],
  ["/gallery", "Gallery"],
  ["/settings", "Settings"]
] as const;

test("anonymous dashboard access is denied", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
});

test.describe("sign-in form before hydration", () => {
  // Without JavaScript the page stays in its server-rendered, not-yet-interactive state.
  test.use({ javaScriptEnabled: false });

  test("posts credentials and keeps submit disabled until interactive", async ({ page }) => {
    await page.goto("/login");
    const form = page.locator("form[data-ready]");
    await expect(form).toHaveAttribute("method", "post");
    await expect(form).toHaveAttribute("data-ready", "false");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeDisabled();
    await page.getByLabel("Email").fill("e2e-shell-pre-hydration@example.invalid");
    await page.getByLabel("Password").fill("E2E-synthetic-password-123");
    await page.getByLabel("Password").press("Enter");
    // No implicit submission happened and no credential reached the URL.
    await expect(page).toHaveURL(/\/login$/);
    expect(page.url()).not.toContain("password");
    expect(page.url()).not.toContain("email");
  });
});

test("all ten built routes render after login", async ({ page }, testInfo) => {
  await signIn(page, accountEmail("shell", testInfo));
  for (const [path, title] of routes) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    // M12c (owner's site sweep): no grey description line under any page title.
    const header = page.getByRole("main").locator("header").first();
    await expect(header.getByRole("heading", { level: 1, name: title })).toBeVisible();
    await expect(header.locator("p"), path).toHaveCount(0);
  }
  await expect(page.getByRole("link", { name: "Diagnostics", exact: true })).toHaveCount(0);
  // M12c: Track Days is hidden until its milestone builds the page.
  await expect(page.getByRole("link", { name: "Track Days", exact: true })).toHaveCount(0);
});

test("the Diagnostics route does not exist", async ({ page }) => {
  const response = await page.goto("/diagnostics");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "Route not found" })).toBeVisible();
});

test("Track Days is a 404 and not in the navigation until its milestone (M12c)", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("shell", testInfo));
  const response = await page.goto("/track-days");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "Route not found" })).toBeVisible();
  await openPage(page, "/");
  await expect(page.getByRole("link", { name: "Track Days" })).toHaveCount(0);
  if (testInfo.project.name === "mobile") {
    await page.getByRole("button", { name: "Open more navigation" }).click();
    await expect(page.getByRole("dialog").getByRole("link", { name: "Gallery" })).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("link", { name: "Track Days" })).toHaveCount(0);
  }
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
  // Log maintenance (M5a), Add refuel (M7) and Add photo (M10b) are enabled.
  await expect(quickActions.getByRole("button", { name: /Log maintenance/ })).toBeEnabled();
  await expect(quickActions.getByRole("button", { name: /Add refuel/ })).toBeEnabled();
  await expect(quickActions.getByRole("button", { name: /Add photo/ })).toBeEnabled();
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
    // This synthetic vehicle is manual, so Overview shows the odometer and (M6) the Current
    // tire setup card, and no telemetry, battery or connection blocks. The four-card connected
    // layout (with the 12 V battery) is asserted per breakpoint in overview.spec.ts.
    const cards = page.getByTestId("primary-metrics").locator(":scope > section");
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toHaveAccessibleName("Odometer");
    await expect(cards.nth(1)).toHaveAccessibleName("Current tire setup");
    await expect(cards.first()).toContainText("64,000 km");
    await expect(page.getByTestId("battery-section")).toHaveCount(0);
    await expect(page.getByTestId("connection-status")).toHaveCount(0);
    const box = await cards.first().boundingBox();
    expect((box?.x ?? -1) >= 0 && (box?.width ?? 0) <= viewport.width).toBe(true);
  }
});
