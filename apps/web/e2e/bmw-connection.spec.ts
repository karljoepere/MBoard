import { expect, test } from "./fixtures";

import { accountEmail, openPage, reviewScreenshot, signIn } from "./helpers";

// Milestone 12f (ADR-030): Settings › BMW CarData says in sentences what each connection does, for
// which car, and refuses a second car. One synthetic owner per project (`e2e-m12f-<project>`) with
// three cars. No test here reaches BMW: the mock is synthetic and the personal rows hold no
// credentials.

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name === "tablet", "M12f flows run on desktop and mobile.");
});

test("BMW CarData: named cars, sentences instead of codes, the daily limit and one car per connection", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("m12f", testInfo));
  await openPage(page, "/settings/bmw");
  const main = page.getByRole("main");
  const connection = (title: string) =>
    main
      .getByRole("listitem")
      .filter({ has: page.getByTestId("bmw-connection-car").filter({ hasText: title }) });
  const mock = connection("Synthetic mock");
  const personal = connection("BMW CarData");

  await expect(mock.getByTestId("bmw-connection-car")).toHaveText(
    "Synthetic mock · Synthetic M12f car"
  );
  await expect(mock.getByTestId("bmw-connection-state")).toHaveText(
    "Connected. Live updates are off."
  );
  await expect(mock.getByTestId("bmw-connection-notice")).toHaveCount(0);
  await expect(personal.getByTestId("bmw-connection-car")).toHaveText(
    "BMW CarData · Synthetic M12f second car"
  );
  await expect(personal.getByTestId("bmw-connection-state")).toHaveText(
    "BMW needs you to sign in again."
  );
  await expect(personal.getByTestId("bmw-connection-notice")).toHaveText(
    "BMW no longer accepts the saved sign-in. Use “Start personal authorization” to sign in again."
  );
  // A stored code or state never reaches the page as it is.
  await expect(main).not.toContainText(/[a-z]+_[a-z]+/);
  await expect(personal.getByRole("button", { name: "Sync now" })).toBeDisabled();

  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
  await reviewScreenshot(page, `m12f-settings-bmw-${testInfo.project.name}`);

  // "Sync now" sends this connection's own car and says when the day's requests are used up.
  const synced = page.waitForResponse("**/api/v1/bmw/connections/*/sync");
  await mock.getByRole("button", { name: "Sync now" }).click();
  expect((await synced).status()).toBe(202);
  // Midnight UTC in Tallinn: 02:00 in winter, 03:00 in summer.
  await expect(
    main.getByText(/^Sync requested\. BMW's daily limit is used up, so it runs after 0[23]:00\.$/)
  ).toBeVisible();
  await reviewScreenshot(page, `m12f-settings-bmw-limit-${testInfo.project.name}`);

  // A second car on the same connection is refused, and the first one keeps it.
  await main.getByLabel("Vehicle").selectOption({ label: "Synthetic M12f third car" });
  const refused = page.waitForResponse("**/api/v1/bmw/connections");
  await main.getByRole("button", { name: "Connect synthetic mock" }).click();
  expect((await refused).status()).toBe(409);
  await expect(main.getByRole("alert")).toHaveText(
    "This BMW connection is already used by Synthetic M12f car. One BMW connection works with one car: disconnect it first to use it for another car."
  );
  await expect(mock.getByTestId("bmw-connection-car")).toHaveText(
    "Synthetic mock · Synthetic M12f car"
  );
  await reviewScreenshot(page, `m12f-settings-bmw-second-car-${testInfo.project.name}`);

  // "Disconnect" names the car it belongs to; here it is only asked, not confirmed.
  const question = page.waitForEvent("dialog");
  const click = mock.getByRole("button", { name: "Disconnect" }).click();
  const dialog = await question;
  expect(dialog.message()).toBe(
    "Disconnect Synthetic M12f car from Synthetic mock? Recorded history will remain."
  );
  await dialog.dismiss();
  await click;
  await expect(mock.getByTestId("bmw-connection-state")).toHaveText(
    "Connected. Live updates are off."
  );
});
