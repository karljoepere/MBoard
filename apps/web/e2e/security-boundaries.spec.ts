import { expect, test } from "@playwright/test";

import { accountEmail, signIn } from "./helpers";

const vehicleWrite = {
  registrationNumber: null,
  vin: null,
  model: "Origin rejection",
  chassis: null,
  modelYear: null,
  engine: null,
  fuelType: null,
  preferredFuelGrade: null,
  fuelTankLiters: null,
  acquiredOn: null,
  acquisitionKm: null,
  acquisitionPriceEurCents: null
};

test("API authorization, Origin checks, and secret-page headers fail closed", async ({
  page
}, testInfo) => {
  const origin = "http://127.0.0.1:3100";
  expect((await page.request.get("/api/v1/vehicles")).status()).toBe(401);
  expect(
    (
      await page.request.post("/api/v1/vehicles", {
        data: vehicleWrite,
        headers: { origin }
      })
    ).status()
  ).toBe(401);
  expect((await page.request.get("/api/v1/invitations")).status()).toBe(403);

  await signIn(page, accountEmail("security", testInfo));
  expect((await page.request.get("/api/v1/invitations")).status()).toBe(403);
  const personalBmw = await page.request.post("/api/v1/bmw/authorize", {
    data: { vehicleId: "00000000-0000-4000-8000-000000000001" },
    headers: { origin }
  });
  expect(personalBmw.status()).toBe(403);
  expect((await personalBmw.json()).error.code).toBe("personal_bmw_disabled");
  expect(
    (
      await page.request.post("/api/v1/invitations", {
        data: { email: "forbidden@example.invalid", expiresInHours: 24 },
        headers: { origin }
      })
    ).status()
  ).toBe(403);
  const missingOrigin = await page.request.post("/api/v1/vehicles", { data: vehicleWrite });
  expect(missingOrigin.status()).toBe(403);
  expect((await missingOrigin.json()).error.code).toBe("invalid_origin");
  const crossOrigin = await page.request.post("/api/v1/vehicles", {
    data: vehicleWrite,
    headers: { origin: "https://attacker.invalid" }
  });
  expect(crossOrigin.status()).toBe(403);
  expect((await crossOrigin.json()).error.code).toBe("invalid_origin");

  for (const path of [
    "/accept-invitation?email=review@example.invalid&token=" + "a".repeat(43),
    "/reset-password?token=synthetic-secret",
    "/dev/mailbox?recipient=review@example.invalid"
  ]) {
    const response = await page.request.get(path);
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["referrer-policy"]).toBe("no-referrer");
    expect(response.headers()["x-robots-tag"]).toContain("noindex");
  }
});
