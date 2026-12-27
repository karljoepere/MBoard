import { expect, test } from "./fixtures";

import { accountEmail, openPage, reviewScreenshot, signIn } from "./helpers";

test("login, empty garage onboarding, vehicle creation, and manual odometer work", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("workflow", testInfo));
  await expect(page.getByRole("heading", { name: "Your garage is empty" })).toBeVisible();
  await page.getByRole("link", { name: "Add your first vehicle" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "My Garage" })).toBeVisible();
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
  await openPage(page, "/");
  await expect(page.getByRole("heading", { name: "M2" })).toBeVisible();
  await expect(page.getByText("12,345 km")).toBeVisible();
  await openPage(page, "/settings/bmw");
  // M12c: plain wording; the mock is offered in test (hidden in production, unit-tested).
  await page.getByRole("button", { name: "Connect synthetic mock" }).click();
  await expect(page.getByTestId("bmw-connection-car")).toHaveText("Synthetic mock · M2");
  await expect(page.getByTestId("bmw-connection-state")).toHaveText(
    "Connected. Live updates are off."
  );
  await expect(page.getByRole("main")).not.toContainText(/deterministic|ready · stream/i);
  await reviewScreenshot(page, `settings-bmw-mock-${testInfo.project.name}`);
  await openPage(page, "/");
  await expect(page.getByTestId("mock-label")).toHaveText("Synthetic mock");
  await expect(page.getByTestId("connection-status")).toContainText(
    "Synthetic mock · snapshots only"
  );
  await reviewScreenshot(page, `overview-${testInfo.project.name}`);
});
