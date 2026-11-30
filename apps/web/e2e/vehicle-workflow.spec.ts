import { expect, test } from "@playwright/test";

import { accountEmail, signIn } from "./helpers";

test("login, empty garage onboarding, vehicle creation, and manual odometer work", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("workflow", testInfo));
  await expect(page.getByRole("heading", { name: "Your garage is empty" })).toBeVisible();
  await page.getByRole("link", { name: "Add your first vehicle" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  // M5d: an honest empty garage with the Add vehicle form collapsed behind its button.
  await expect(page.getByTestId("garage-empty")).toContainText("No vehicles yet");
  const add = page.getByRole("button", { name: "Add vehicle", exact: true });
  await expect(add).toHaveAttribute("aria-expanded", "false");
  await add.click();
  await expect(page.getByLabel("Model *", { exact: true })).toBeFocused();
  await page.getByLabel("Model *", { exact: true }).fill("M2");
  await page.getByLabel("Chassis / generation").fill("F87");
  await page.getByRole("button", { name: "Save new vehicle" }).click();
  await expect(page.getByRole("heading", { name: "M2" })).toBeVisible();
  await expect(add).toHaveAttribute("aria-expanded", "false");
  await page.getByLabel("Kilometres").fill("12345");
  await page.getByLabel("Measured at").fill("2026-11-26T12:30");
  await page.getByRole("button", { name: "Add reading" }).click();
  await expect(page.getByText("12,345 km")).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "M2" })).toBeVisible();
  await expect(page.getByText("12,345 km")).toBeVisible();
  await page.goto("/settings");
  await page.getByRole("button", { name: "Connect deterministic mock" }).click();
  await expect(page.getByText("Deterministic mock", { exact: true })).toBeVisible();
  await expect(page.getByText(/ready · stream stopped/i)).toBeVisible();
  if (process.env.MBOARD_CAPTURE_REVIEW === "1") {
    await page.screenshot({
      animations: "disabled",
      fullPage: true,
      path: `test-results/review-settings-${testInfo.project.name}.png`
    });
  }
  await page.goto("/");
  await expect(page.getByTestId("mode-badge")).toHaveText("Synthetic mock");
  await expect(page.getByTestId("connection-status")).toContainText(
    "Synthetic mock · snapshots only"
  );
  if (process.env.MBOARD_CAPTURE_REVIEW === "1") {
    await page.screenshot({
      animations: "disabled",
      fullPage: true,
      path: `test-results/review-overview-${testInfo.project.name}.png`
    });
  }
});
