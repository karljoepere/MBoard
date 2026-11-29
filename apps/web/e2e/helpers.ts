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

/**
 * The secondary grid holds exactly the given cards in order: two columns from the 1024 px desktop
 * breakpoint, one column below it, and every card keeps its own content height.
 */
export async function expectSecondaryGrid(page: Page, testInfo: TestInfo, cardIds: string[]) {
  const grid = page.getByTestId("overview-secondary");
  const cards = grid.locator(":scope > section");
  await expect(cards).toHaveCount(cardIds.length);
  expect(
    await cards.evaluateAll((elements) => elements.map((element) => element.dataset.testid))
  ).toEqual(cardIds);
  const layout = await grid.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      columns: style.gridTemplateColumns.split(" ").filter(Boolean).length,
      alignItems: style.alignItems
    };
  });
  expect(layout.columns).toBe(testInfo.project.name === "desktop" ? 2 : 1);
  // Cards are not stretched to the row height (Chrome reports items-start as "flow-start").
  expect(["normal", "stretch"]).not.toContain(layout.alignItems);
  const boxes = await cards.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { x: Math.round(rect.x), y: Math.round(rect.y) };
    })
  );
  if (cardIds.length >= 2) {
    if (testInfo.project.name === "desktop") {
      expect(boxes[0]?.y).toBe(boxes[1]?.y);
      expect((boxes[1]?.x ?? 0) > (boxes[0]?.x ?? 0)).toBe(true);
    } else {
      expect(boxes[0]?.x).toBe(boxes[1]?.x);
      expect((boxes[1]?.y ?? 0) > (boxes[0]?.y ?? 0)).toBe(true);
    }
  }
}
