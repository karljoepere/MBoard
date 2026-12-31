import { localCalendarDate } from "@mboard/domain";

import { expect, test } from "./fixtures";

import { accountEmail, openPage, reviewScreenshot, signIn } from "./helpers";

/*
 * v0.20.1: "Next service" on the Overview when every schedule is OK (owner decision, 31 Dec 2026):
 * the schedule with the fewest kilometres left and the one with the fewest days left. One synthetic
 * account per project with an empty garage (seed.ts); invented numbers.
 */
test("Next service names the nearest schedule by distance and by date", async ({
  page
}, testInfo) => {
  await signIn(page, accountEmail("next-service", testInfo));
  const headers = { origin: new URL(page.url()).origin };
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(`/api/v1/vehicles${path}`, { headers, data });
    expect(response.ok(), `${path}: ${await response.text()}`).toBe(true);
    return (await response.json()) as { data: { id: string } };
  };
  const { data: car } = await post("", {
    model: "Synthetic service car",
    registrationNumber: null,
    vin: null,
    chassis: null,
    modelYear: null,
    engine: null,
    fuelType: "gasoline",
    preferredFuelGrade: null,
    fuelTankLiters: null,
    acquiredOn: null,
    acquisitionKm: null,
    acquisitionPriceEurCents: null
  });
  await post(`/${car.id}/odometer-readings`, {
    km: 50_000,
    measuredAt: new Date().toISOString()
  });
  const schedule = (
    key: string,
    interval: { km: number | null; months: number },
    last: { km: number | null; daysAgo: number }
  ) =>
    post(`/${car.id}/maintenance-schedules`, {
      type: { kind: "catalogue", key },
      intervalKm: interval.km,
      intervalMonths: interval.months,
      notes: null,
      baselineOn: localCalendarDate(new Date(Date.now() - last.daysAgo * 86_400_000)),
      baselineKm: last.km
    });
  // 17,000 km and about 370 days left; more than half of the interval is used.
  await schedule("cabin_filter", { km: 30_000, months: 24 }, { km: 37_000, daysAgo: 360 });
  // 6,000 km and about 250 days left; a third is used.
  await schedule("engine_oil_filter", { km: 7_000, months: 12 }, { km: 49_000, daysAgo: 115 });

  const card = page.getByTestId("overview-maintenance");
  const lines = card.getByRole("listitem");
  await openPage(page, "/");
  await expect(card.getByRole("heading", { name: "Next service", exact: true })).toBeVisible();
  await expect(lines).toHaveCount(1);
  await expect(lines).toContainText("Engine oil and filter");
  await expect(lines).toContainText("Next at 56,000 km (6,000 km remaining)");
  await expect(lines).toContainText(/Next by \d{1,2} \w+ \d{4} \(\d{3} days remaining\)/);
  await expectFits(testInfo.project.name, "one");

  // By date only, about 90 days left: now the nearest by date is another one than by distance.
  await schedule("brake_fluid", { km: null, months: 24 }, { km: null, daysAgo: 640 });
  await openPage(page, "/");
  await expect(card.getByRole("heading", { name: "Next service", exact: true })).toBeVisible();
  await expect(lines).toHaveCount(2);
  await expect(lines.nth(0)).toContainText("Brake fluid");
  await expect(lines.nth(0)).toContainText(/Next by .+ \(\d{2} days remaining\)/);
  await expect(lines.nth(0)).not.toContainText("Next at");
  await expect(lines.nth(1)).toContainText("Engine oil and filter");
  await expect(lines.nth(1)).toContainText("Next at 56,000 km (6,000 km remaining)");
  // Equal emphasis: the two names look the same.
  const weights = await lines.evaluateAll((items) =>
    items.map((item) => {
      const name = item.querySelector("span");
      if (!name) return null;
      const { color, fontSize, fontWeight } = getComputedStyle(name);
      return `${fontWeight} ${fontSize} ${color}`;
    })
  );
  expect(weights[0]).toBeTruthy();
  expect(weights[0]).toBe(weights[1]);
  await expectFits(testInfo.project.name, "two");

  // The Maintenance page keeps its own order, with the cabin filter between the two.
  await openPage(page, "/maintenance");
  const names = await page.getByTestId("schedule").allInnerTexts();
  expect(names.map((text) => /Brake fluid|Cabin filter|Engine oil/.exec(text)?.[0])).toEqual([
    "Brake fluid",
    "Cabin filter",
    "Engine oil"
  ]);

  async function expectFits(project: string, count: string) {
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow, `${project}, ${count}`).toBeLessThanOrEqual(0);
    await reviewScreenshot(page, `next-service-${count}-${project}`);
  }
});
