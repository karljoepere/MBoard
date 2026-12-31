import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  syntheticJpegWithExifDates,
  syntheticOwnCarPicture,
  syntheticPdf
} from "@mboard/integrations/testing";

import { expect, test, type Locator, type Page } from "./fixtures";

import { accountEmail, goTo, LONG_FLOW_TIMEOUT, openPage, signIn } from "./helpers";

/*
 * v0.20.1: where the keyboard is after a dialog closes. The focus goes back to the button that
 * opened the dialog, or to the heading of the same list when that button is gone. One synthetic
 * account per project with an empty garage (seed.ts); the setup adds a manual car with its records.
 * Every dialog here is opened and closed with the keyboard only.
 */
const storageState = join(
  tmpdir(),
  `mboard-e2e-focus-${process.env.TEST_WORKER_INDEX ?? "main"}.json`
);
test.use({ storageState });

const MUTATION_TIMEOUT = 30_000;
const CAR = "Synthetic focus car";
const OLD_CAR = "Synthetic archived car";

const vehicleBody = (model: string, vin: string | null = null) => ({
  model,
  registrationNumber: null,
  vin,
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

test.beforeAll(async ({ browser }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL;
  if (!baseURL) throw new Error("The Playwright baseURL is not configured.");
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await signIn(page, accountEmail("focus", testInfo));
  await context.storageState({ path: storageState });

  const headers = { origin: baseURL };
  const vehicles = (await (await page.request.get("/api/v1/vehicles")).json()) as {
    data: unknown[];
  };
  // A worker that restarts after a failed test finds the records of its first run.
  if (vehicles.data.length === 0) {
    const post = async (path: string, data: unknown) => {
      const response = await page.request.post(`/api/v1/vehicles${path}`, { headers, data });
      expect(response.ok(), `${path}: ${await response.text()}`).toBe(true);
      const text = await response.text();
      return text ? ((JSON.parse(text) as { data: { id: string } }).data ?? null) : null;
    };
    const car = await post("", vehicleBody(CAR, "WBAE2EF0C00000001"));
    const base = `/${car?.id}`;
    for (const [index, location] of ["Alpha", "Beta", "Gamma"].entries())
      await post(`${base}/refuels`, {
        station: { chain: "other", location: `Synthetic ${location}` },
        refuelledAt: `2026-03-0${index + 1}T10:00:00.000Z`,
        grade: "98",
        litres: 30,
        totalCents: 5_000,
        idempotencyKey: randomUUID()
      });
    let item: { id: string } | null = null;
    for (const title of ["Synthetic first task", "Synthetic second task"])
      item = await post(`${base}/action-items`, {
        kind: "task",
        title,
        status: "open",
        priority: "medium",
        deadlineOn: null,
        estimatedCostCents: null,
        notes: null,
        resolvedByEventId: null,
        idempotencyKey: randomUUID()
      });
    for (const name of ["Synthetic one.pdf", "Synthetic two.pdf"]) {
      const file = {
        name,
        mimeType: "application/pdf",
        buffer: Buffer.from(syntheticPdf(`synthetic focus ${name}`))
      };
      const uploaded = await page.request.post(`/api/v1/vehicles${base}/attachments`, {
        headers,
        multipart: { target: "action_item", targetId: item?.id ?? "", file }
      });
      expect(uploaded.status()).toBe(201);
    }
    for (const code of ["ZZ01", "ZZ02"])
      await post(`${base}/factory-specification/options`, {
        code,
        name: `Synthetic option ${code}`,
        source: "owner"
      });
    for (const seed of [1, 2]) {
      const photo = await page.request.post(`/api/v1/vehicles${base}/gallery/photos`, {
        headers,
        multipart: {
          file: {
            name: `Synthetic ${seed}.jpg`,
            mimeType: "image/jpeg",
            buffer: Buffer.from(
              await syntheticJpegWithExifDates({ width: 320 + seed, height: 240 })
            )
          }
        }
      });
      expect(photo.status(), await photo.text()).toBe(201);
    }
    const old = await post("", vehicleBody(OLD_CAR));
    await post(`/${old?.id}/archive`, undefined);
    await post(`${base}/select`, undefined);
  }
  await context.close();
});

/** Opens with the keyboard, as a person without a mouse does. */
async function pressOn(button: Locator) {
  await button.focus();
  await expect(button).toBeFocused();
  await button.press("Enter");
}

/**
 * Radix hands Escape over to a dialog inside another one a few milliseconds after it is shown (the
 * same in 1.3.1 and 1.3.6). No person is that fast, but a test is, and closes both.
 */
async function escapeInnerDialog(page: Page) {
  await page.waitForTimeout(250);
  await page.keyboard.press("Escape");
}

const confirmDialog = (page: Page, name: string) => page.getByRole("alertdialog", { name });

test("a confirmation returns to its button after Cancel, Escape and Close", async ({ page }) => {
  await openPage(page, "/fuel-consumption");
  const trigger = page.getByRole("button", { name: /^Delete refuel .*Gamma$/ });
  const confirm = confirmDialog(page, "Delete this refuel?");
  for (const leave of ["Cancel", "Escape", "Close"]) {
    await pressOn(trigger);
    await expect(confirm).toBeVisible();
    if (leave === "Escape") await page.keyboard.press("Escape");
    else await confirm.getByRole("button", { name: leave }).press("Enter");
    await expect(confirm).toBeHidden();
    await expect(trigger, `after ${leave}`).toBeFocused();
  }
});

test("a confirmed delete goes to the heading of its list, also for the last row", async ({
  page
}) => {
  await openPage(page, "/fuel-consumption");
  const rows = page.getByTestId("refuel-row");
  const confirm = confirmDialog(page, "Delete this refuel?");
  await expect(rows).toHaveCount(3);
  for (const left of [2, 1, 0]) {
    await pressOn(page.getByRole("button", { name: /^Delete refuel / }).first());
    await confirm.getByRole("button", { name: "Delete refuel" }).press("Enter");
    await expect(rows).toHaveCount(left, { timeout: MUTATION_TIMEOUT });
    // Without refuels the list and its heading are gone too: the page's own heading is next.
    const heading = left > 0 ? /^Refuels/ : "Fuel";
    await expect(page.getByRole("heading", { name: heading })).toBeFocused();
  }
});

test("a form dialog returns to its button, and to the list when its item has left it", async ({
  page
}) => {
  await openPage(page, "/maintenance");
  const row = page.getByTestId("action-item").filter({ hasText: "Synthetic first task" });
  await pressOn(row.getByTestId("action-item-toggle"));
  const edit = row.getByRole("button", { name: "Edit", exact: true });
  const dialog = page.getByRole("dialog", { name: "Edit action item" });
  await pressOn(edit);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(edit).toBeFocused();

  // Saved: the button is still there.
  await pressOn(edit);
  await dialog.getByLabel("Title").fill("Synthetic first task, edited");
  await dialog.getByLabel("Title").press("Enter");
  await expect(dialog).toBeHidden({ timeout: MUTATION_TIMEOUT });
  const edited = page.getByTestId("action-item").filter({ hasText: "first task, edited" });
  await expect(edited).toBeVisible({ timeout: MUTATION_TIMEOUT });
  await expect(edited.getByRole("button", { name: "Edit", exact: true })).toBeFocused();

  // Closed: the item leaves the list of open ones, and its button with it.
  await pressOn(edited.getByRole("button", { name: "Close", exact: true }));
  await dialog.getByRole("button", { name: /^Save/ }).press("Enter");
  await expect(edited).toHaveCount(0, { timeout: MUTATION_TIMEOUT });
  await expect(page.getByRole("heading", { name: "Tasks (1)" })).toBeFocused();
});

test("attachments: the file picker dialog and a removed file", async ({ page }) => {
  await openPage(page, "/maintenance");
  const row = page.getByTestId("action-item").filter({ hasText: "Synthetic second task" });
  await pressOn(row.getByTestId("action-item-toggle"));
  const section = row.getByTestId("attachments-section");
  const files = section.getByTestId("attachment");
  await expect(files).toHaveCount(2);

  // Removed from the record: the row goes, its section stays.
  await pressOn(files.first().getByRole("button", { name: "Remove" }));
  await confirmDialog(page, "Remove and delete this file?")
    .getByRole("button", { name: "Remove and delete file" })
    .press("Enter");
  await expect(files).toHaveCount(1, { timeout: MUTATION_TIMEOUT });
  await expect(section.locator("summary")).toBeFocused();

  // A file of this car that isn't attached here yet, so there is one to choose.
  const origin = new URL(page.url()).origin;
  const list = (await (await page.request.get("/api/v1/vehicles")).json()) as {
    data: Array<{ id: string; model: string }>;
  };
  const base = `/api/v1/vehicles/${list.data.find(({ model }) => model === CAR)?.id}`;
  const event = await page.request.post(`${base}/action-items`, {
    headers: { origin },
    data: {
      kind: "task",
      title: "Synthetic issue with a file",
      status: "open",
      priority: "low",
      deadlineOn: null,
      estimatedCostCents: null,
      notes: null,
      resolvedByEventId: null,
      idempotencyKey: randomUUID()
    }
  });
  const { data: issue } = (await event.json()) as { data: { id: string } };
  const uploaded = await page.request.post(`${base}/attachments`, {
    headers: { origin },
    multipart: {
      target: "action_item",
      targetId: issue.id,
      file: {
        name: "Synthetic shared.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from(syntheticPdf("synthetic focus shared"))
      }
    }
  });
  expect(uploaded.status()).toBe(201);

  await goTo(page, "/maintenance");
  await pressOn(row.getByTestId("action-item-toggle"));
  const attach = section.getByRole("button", { name: "Attach existing file" });
  const picker = page.getByRole("dialog", { name: "Attach an existing file" });
  await pressOn(attach);
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(attach).toBeFocused();

  // The last file that could be attached: the button stays, but it is disabled now.
  await pressOn(attach);
  await picker.getByRole("button", { name: "Attach Synthetic shared.pdf" }).press("Enter");
  await expect(files).toHaveCount(2, { timeout: MUTATION_TIMEOUT });
  await expect(attach).toBeDisabled();
  await expect(section.locator("summary")).toBeFocused();
});

test("a dialog opened inside another one returns into the first", async ({ page }) => {
  await openPage(page, "/factory-specification");
  const edit = page
    .getByTestId("page-actions")
    .getByRole("button", { name: /^(Edit|Add facts|Enter)/ })
    .first();
  await pressOn(edit);
  const first = page.getByRole("dialog", { name: "Edit factory specification" });
  const picture = first.getByTestId("edit-picture");
  await picture.getByTestId("picture-file").setInputFiles({
    name: "car.png",
    mimeType: "image/png",
    buffer: Buffer.from(await syntheticOwnCarPicture())
  });
  const remove = picture.getByRole("button", { name: "Remove your picture" });
  await expect(remove).toBeVisible({ timeout: MUTATION_TIMEOUT });
  const confirm = confirmDialog(page, "Remove your picture?");
  await pressOn(remove);
  await expect(confirm).toBeVisible();
  await escapeInnerDialog(page);
  await expect(confirm).toBeHidden();
  await expect(first).toBeVisible();
  await expect(remove).toBeFocused();

  // Removed: the button is gone, but the focus stays in the first dialog.
  await pressOn(remove);
  await confirm.getByRole("button", { name: "Remove and delete file" }).press("Enter");
  await expect(remove).toHaveCount(0, { timeout: MUTATION_TIMEOUT });
  await expect(picture.getByRole("heading", { name: "Picture" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(first).toBeHidden();
  await expect(edit).toBeFocused();
});

test("a removed option goes to the heading of the option codes", async ({ page }) => {
  await openPage(page, "/factory-specification");
  const card = page.getByTestId("option-codes");
  for (const [code, left] of [
    ["ZZ01", 1],
    ["ZZ02", 0]
  ] as const) {
    await pressOn(card.getByRole("button", { name: `Actions for option ${code}` }));
    await page.getByRole("menuitem", { name: "Remove" }).press("Enter");
    await confirmDialog(page, `Remove option ${code}?`)
      .getByRole("button", { name: "Remove option" })
      .press("Enter");
    const heading = card.getByRole("heading", { name: `Option codes (${left})` });
    await expect(heading).toBeVisible({ timeout: MUTATION_TIMEOUT });
    await expect(heading).toBeFocused();
  }
});

test("the VIN question returns to Save vehicle", async ({ page }) => {
  await openPage(page, "/settings/garage");
  const card = page
    .getByRole("heading", { name: CAR, exact: true })
    .locator("xpath=ancestor::section[1]");
  await card.getByText("Edit vehicle information").click();
  await card.getByLabel("Private VIN").fill("WBAE2EF0C00000002");
  const save = card.getByRole("button", { name: "Save vehicle" });
  const confirm = confirmDialog(page, "Correct the VIN of this car?");
  await pressOn(save);
  await expect(confirm).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(save).toBeFocused();
  await pressOn(save);
  await confirm.getByRole("button", { name: "Correct VIN for the same car" }).press("Enter");
  await expect(page.getByText("Saved successfully.")).toBeVisible({ timeout: MUTATION_TIMEOUT });
  await expect(save).toBeFocused();
});

test("gallery: deleted photos and a deleted album", async ({ page }) => {
  test.setTimeout(LONG_FLOW_TIMEOUT);
  await openPage(page, "/gallery");
  // An album made with the keyboard; its page is left when it is deleted.
  const newAlbum = page.getByRole("button", { name: "New album" });
  await pressOn(newAlbum);
  const naming = page.getByRole("dialog", { name: "New album" });
  await naming.getByLabel("Name").fill("Synthetic album");
  await naming.getByLabel("Name").press("Enter");
  await expect(naming).toBeHidden({ timeout: MUTATION_TIMEOUT });
  await expect(newAlbum).toBeFocused();
  await page.getByRole("link", { name: /Synthetic album/ }).press("Enter");
  await expect(page).toHaveURL(/album=/, { timeout: MUTATION_TIMEOUT });
  await pressOn(page.getByRole("button", { name: "Delete album" }));
  await confirmDialog(page, "Delete album")
    .getByRole("button", { name: "Delete album" })
    .press("Enter");
  await expect(newAlbum).toBeVisible({ timeout: MUTATION_TIMEOUT });
  await expect(page.getByRole("heading", { level: 1, name: "Gallery" })).toBeFocused();

  // A selection: its toolbar loses the Delete button at once.
  await pressOn(page.getByRole("button", { name: "Select", exact: true }));
  await page.getByTestId("photo-tile").first().press("Space");
  await pressOn(page.getByRole("button", { name: "Delete 1 photo" }));
  await confirmDialog(page, "Delete photo")
    .getByRole("button", { name: "Delete photo" })
    .press("Enter");
  await expect(page.getByTestId("photo-tile")).toHaveCount(1, { timeout: MUTATION_TIMEOUT });
  await expect(page.getByRole("heading", { name: /^All photos/ })).toBeFocused();

  // The last photo, deleted in the viewer, which closes with it.
  await goTo(page, "/gallery");
  await page.getByTestId("photo-tile").press("Enter");
  const viewer = page.getByTestId("photo-viewer");
  const remove = viewer.getByRole("button", { name: "Delete photo" });
  await pressOn(remove);
  await expect(confirmDialog(page, "Delete photo")).toBeVisible();
  await escapeInnerDialog(page);
  await expect(remove).toBeFocused();
  await pressOn(remove);
  await confirmDialog(page, "Delete photo")
    .getByRole("button", { name: "Delete photo" })
    .press("Enter");
  await expect(viewer).toBeHidden({ timeout: MUTATION_TIMEOUT });
  await expect(page.getByRole("heading", { name: /^All photos/ })).toBeFocused();
});

test("settings: a revoked link and a deleted vehicle", async ({ page }) => {
  await openPage(page, "/settings/sharing");
  const create = page.getByRole("button", { name: "New share link" });
  await pressOn(create);
  const form = page.getByRole("dialog", { name: "New share link" });
  await form.getByLabel(/^Name/).fill("Synthetic buyer");
  await form.getByRole("button", { name: "Create link" }).press("Enter");
  const created = page.getByRole("dialog", { name: "Your share link" });
  await expect(created).toBeVisible({ timeout: MUTATION_TIMEOUT });
  await page.keyboard.press("Escape");
  await expect(create).toBeFocused();
  await pressOn(page.getByRole("button", { name: "Revoke Synthetic buyer" }));
  await confirmDialog(page, "Revoke Synthetic buyer?")
    .getByRole("button", { name: "Revoke link" })
    .press("Enter");
  await expect(page.getByRole("button", { name: "Remove Synthetic buyer" })).toBeVisible({
    timeout: MUTATION_TIMEOUT
  });
  await expect(page.locator(":focus")).toHaveRole("heading");

  await goTo(page, "/settings/data");
  const trigger = page.getByRole("button", { name: `Delete permanently: ${OLD_CAR}` });
  const dialog = page.getByRole("dialog", { name: `Delete ${OLD_CAR} permanently?` });
  await pressOn(trigger);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await pressOn(trigger);
  await dialog.getByLabel(`Type ${OLD_CAR} to confirm`).fill(OLD_CAR);
  await dialog.getByRole("button", { name: "Delete permanently" }).press("Enter");
  await expect(trigger).toHaveCount(0, { timeout: MUTATION_TIMEOUT });
  await expect(page.getByRole("heading", { name: "Delete a vehicle permanently" })).toBeFocused();
});
