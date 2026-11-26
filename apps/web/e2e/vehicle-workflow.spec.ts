import { expect, test } from "@playwright/test";

import { accountEmail, signIn } from "./helpers";

test("login, empty garage onboarding, vehicle creation, and manual odometer work", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("workflow", testInfo));
  await expect(page.getByRole("heading", { name: "Your garage is empty" })).toBeVisible();
  await page.getByRole("link", { name: "Add your first vehicle" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await page.getByLabel("Nickname *").fill("Road test car");
  await page.getByLabel("Model", { exact: true }).fill("M2");
  await page.getByLabel("Chassis / generation").fill("F87");
  await page.getByRole("button", { name: "Add vehicle" }).click();
  await expect(page.getByRole("heading", { name: "Road test car" })).toBeVisible();
  await page.getByLabel("Kilometres").fill("12345");
  await page.getByLabel("Measured at").fill("2026-11-26T12:30");
  await page.getByRole("button", { name: "Add reading" }).click();
  await expect(page.getByText("12,345 km")).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Road test car" })).toBeVisible();
  await expect(page.getByText("12,345 km")).toBeVisible();
  if (process.env.MBOARD_CAPTURE_REVIEW === "1") {
    await page.screenshot({
      animations: "disabled",
      fullPage: true,
      path: `test-results/review-overview-${testInfo.project.name}.png`
    });
  }
});
