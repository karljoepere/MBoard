import { expect, test } from "./fixtures";

import { accountEmail, signIn } from "./helpers";

const validVehicleWrite = {
  registrationNumber: null,
  vin: null,
  model: "Forged update",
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

test("guessed cross-tenant IDs are denied by the versioned API", async ({ page }, testInfo) => {
  await page.setExtraHTTPHeaders({
    "x-real-ip": testInfo.project.name === "mobile" ? "192.0.2.41" : "192.0.2.40"
  });
  await signIn(page, accountEmail("isolation-owner", testInfo));
  const ownerResponse = await page.request.get("/api/v1/vehicles");
  expect(ownerResponse.status()).toBe(200);
  const ownerVehicles = (await ownerResponse.json()) as { data: Array<{ id: string }> };
  const foreignVehicleId = ownerVehicles.data[0]?.id;
  expect(foreignVehicleId).toBeTruthy();

  await page.context().clearCookies();
  await signIn(page, accountEmail("isolation-attacker", testInfo));
  const origin = new URL(page.url()).origin;
  const ownResponse = await page.request.get("/api/v1/vehicles");
  expect(await ownResponse.json()).toEqual({ data: [] });

  const update = await page.request.patch(`/api/v1/vehicles/${foreignVehicleId}`, {
    data: { ...validVehicleWrite, updatedAt: "2026-01-01T00:00:00Z" },
    headers: { origin }
  });
  expect(update.status()).toBe(404);

  const archive = await page.request.post(`/api/v1/vehicles/${foreignVehicleId}/archive`, {
    headers: { origin }
  });
  expect(archive.status()).toBe(404);

  // M11a: permanent deletion, even with the foreign vehicle's real model typed.
  const deletion = await page.request.delete(`/api/v1/vehicles/${foreignVehicleId}`, {
    data: { confirmModel: "Demo BMW M2" },
    headers: { origin }
  });
  expect(deletion.status()).toBe(404);

  const select = await page.request.post(`/api/v1/vehicles/${foreignVehicleId}/select`, {
    headers: { origin }
  });
  expect(select.status()).toBe(404);

  const odometerWrite = await page.request.post(
    `/api/v1/vehicles/${foreignVehicleId}/odometer-readings`,
    {
      data: { km: 1, measuredAt: "2026-11-26T12:30:00.000Z" },
      headers: { origin }
    }
  );
  expect(odometerWrite.status()).toBe(404);

  const odometerRead = await page.request.get(
    `/api/v1/vehicles/${foreignVehicleId}/odometer-readings`
  );
  expect(odometerRead.status()).toBe(200);
  expect(await odometerRead.json()).toEqual({ data: [] });

  const telemetryRead = await page.request.get(`/api/v1/vehicles/${foreignVehicleId}/telemetry`);
  expect(telemetryRead.status()).toBe(200);
  expect(await telemetryRead.json()).toEqual({ data: [] });

  const mockConnection = await page.request.post("/api/v1/bmw/connections", {
    data: { vehicleId: foreignVehicleId },
    headers: { origin }
  });
  expect(mockConnection.status()).toBe(404);
});
