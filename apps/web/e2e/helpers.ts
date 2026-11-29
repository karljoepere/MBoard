import type { Page, TestInfo } from "@playwright/test";
import { expect } from "@playwright/test";

export const e2ePassword = "E2E-synthetic-password-123";

export function accountEmail(
  kind:
    | "m5-actions"
    | "m5-attacker"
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

export async function signIn(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(e2ePassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
}
