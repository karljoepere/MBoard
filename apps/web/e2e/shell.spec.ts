import { expect, test } from "@playwright/test";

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

test("all eleven approved routes render without Diagnostics", async ({ page }) => {
  for (const [path, title] of routes) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  }

  await expect(page.getByText("Diagnostics", { exact: true })).toHaveCount(0);
});

test("mobile navigation exposes quick actions and remaining routes", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "Mobile-only behavior");
  await page.goto("/");

  await page.getByRole("button", { name: "Open quick actions" }).click();
  const quickActions = page.getByRole("dialog");
  await expect(quickActions.getByRole("heading", { name: "Quick actions" })).toBeVisible();
  await expect(quickActions.getByRole("button", { name: /Log maintenance/ })).toBeDisabled();
  await quickActions.getByRole("button", { name: "Close" }).click();
  await expect(quickActions).toBeHidden();

  await page.getByRole("button", { name: "Open more navigation" }).click();
  await expect(page.getByRole("dialog").getByRole("link", { name: "Gallery" })).toBeVisible();
});
