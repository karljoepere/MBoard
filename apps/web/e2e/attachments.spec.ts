import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "@playwright/test";

import {
  SYNTHETIC_EXIF_MARKER,
  SYNTHETIC_SVG,
  syntheticHeicHeader,
  syntheticJpegWithGps,
  syntheticPdf
} from "@mboard/integrations/testing";

import { accountEmail, signIn } from "./helpers";

/** All files are synthetic and generated here; nothing real is uploaded. */
const pdfFile = (name: string, padding = 0) => ({
  name,
  mimeType: "application/pdf",
  buffer: Buffer.from(syntheticPdf(`synthetic e2e ${name}`, padding))
});

async function vehicleBase(page: Page): Promise<string> {
  const vehicles = (await (await page.request.get("/api/v1/vehicles")).json()) as {
    data: Array<{ id: string }>;
  };
  const id = vehicles.data[0]?.id;
  expect(id).toBeTruthy();
  return `/api/v1/vehicles/${id}`;
}

async function openEvent(page: Page) {
  await page.goto("/history");
  await page.getByTestId("history-entry").filter({ hasText: "Synthetic oil service" }).click();
  await expect(page.getByTestId("history-detail")).toBeVisible();
  return page.getByRole("region", { name: "Attachments of this service event" });
}

async function expectNoOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow, label).toBeLessThanOrEqual(0);
}

/** Screenshots for the visual review at the project width and at 320 px (test data only). */
async function captureWidths(page: Page, testInfo: TestInfo, name: string) {
  await expectNoOverflow(page, `${testInfo.project.name} ${name}`);
  await page.screenshot({
    path: testInfo.outputPath(`${name}-${testInfo.project.name}.png`),
    fullPage: true
  });
  const original = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 720 });
  await expectNoOverflow(page, `320px ${name}`);
  await page.screenshot({ path: testInfo.outputPath(`${name}-320.png`), fullPage: true });
  if (original) await page.setViewportSize(original);
}

test("uploads a PDF and a JPEG to an event, views and downloads them, shares one and removes with confirmation", async ({
  page
}, testInfo) => {
  test.setTimeout(120_000);
  await signIn(page, accountEmail("m5b-attachments", testInfo));
  const section = await openEvent(page);
  await expect(section.getByText("No files attached yet.")).toBeVisible();
  await expect(section.getByTestId("attachment-usage")).toHaveText(
    "PDF, JPEG, PNG or WebP up to 20 MB · 0 MB of 3 MB used"
  );

  // Upload a PDF through the file picker (the input that also offers the camera on phones).
  const picker = section.getByLabel("Attach file to this service event");
  await expect(picker).toHaveAttribute("accept", /application\/pdf/);
  await expect(picker).toHaveAttribute("accept", /image\/jpeg/);
  await picker.setInputFiles(pdfFile("Synthetic invoice.pdf"));
  await expect(section.getByTestId("attachment-status")).toHaveText(
    "Attached Synthetic invoice.pdf."
  );
  await expect(section.getByTestId("attachment-name")).toHaveText(["Synthetic invoice.pdf"]);
  // The upload date is the Europe/Tallinn calendar date, not the UTC date.
  const tallinnToday = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Europe/Tallinn"
  }).format(new Date());
  await expect(section.getByTestId("attachment")).toContainText(`added ${tallinnToday}`);

  // A JPEG with synthetic EXIF/GPS becomes a stripped WebP preview.
  await picker.setInputFiles({
    name: "IMG_0001.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from(await syntheticJpegWithGps({ width: 400, height: 300, orientation: 1 }))
  });
  await expect(section.getByTestId("attachment-status")).toHaveText("Attached IMG_0001.webp.");
  await expect(section.getByTestId("attachment")).toHaveCount(2);
  await expect(section.getByTestId("attachment-usage")).toHaveText(/(bytes|KB) of 3 MB used$/);

  const image = section.getByTestId("attachment").filter({ hasText: "IMG_0001.webp" });
  await expect(image.getByText(/^Image · /)).toBeVisible();
  const preview = image.locator("img");
  await expect(preview).toBeVisible();
  await expect
    .poll(() => preview.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBeGreaterThan(0);
  const view = image.getByRole("link", { name: "View IMG_0001.webp" });
  await expect(view).toHaveAttribute("target", "_blank");
  await expect(view).toHaveAttribute("rel", "noopener noreferrer");
  const imageUrl = (await view.getAttribute("href")) ?? "";
  const imageResponse = await page.request.get(imageUrl);
  expect(imageResponse.status()).toBe(200);
  expect(imageResponse.headers()["content-type"]).toBe("image/webp");
  expect(imageResponse.headers()["content-disposition"]).toMatch(
    /^inline; filename="IMG_0001\.webp"/
  );
  expect(imageResponse.headers()["x-content-type-options"]).toBe("nosniff");
  expect(imageResponse.headers()["content-security-policy"]).toContain("sandbox");
  expect(imageResponse.headers()["cache-control"]).toContain("no-store");
  const imageBytes = await imageResponse.body();
  expect(imageBytes.includes(Buffer.from(SYNTHETIC_EXIF_MARKER))).toBe(false);
  expect(imageBytes.includes(Buffer.from("Exif"))).toBe(false);

  // The PDF downloads as an attachment with its sanitized name.
  const pdfRow = section.getByTestId("attachment").filter({ hasText: "Synthetic invoice.pdf" });
  const download = page.waitForEvent("download");
  await pdfRow.getByRole("link", { name: "Download Synthetic invoice.pdf" }).click();
  expect((await download).suggestedFilename()).toBe("Synthetic invoice.pdf");
  const pdfUrl =
    (await pdfRow
      .getByRole("link", { name: "Download Synthetic invoice.pdf" })
      .getAttribute("href")) ?? "";
  const pdfResponse = await page.request.get(pdfUrl);
  expect(pdfResponse.headers()["content-type"]).toBe("application/pdf");
  expect(pdfResponse.headers()["content-disposition"]).toBe(
    "attachment; filename=\"Synthetic invoice.pdf\"; filename*=UTF-8''Synthetic%20invoice.pdf"
  );
  expect(pdfResponse.headers()["x-content-type-options"]).toBe("nosniff");
  expect(Buffer.compare(await pdfResponse.body(), pdfFile("Synthetic invoice.pdf").buffer)).toBe(0);

  await captureWidths(page, testInfo, "history-attachments");

  // Attach the same PDF to an action item (shared by reference, not copied).
  await page.goto("/maintenance");
  const item = page.getByTestId("action-item").filter({ hasText: "Synthetic attachment task" });
  // M5d: the compact row expands in place to show its attachments section.
  await expect(item.getByTestId("action-item-files")).toHaveCount(0);
  await item.getByTestId("action-item-toggle").click();
  await expect(item.getByTestId("action-item-toggle")).toHaveAttribute("aria-expanded", "true");
  await item.getByText("Attachments (0)").click();
  await item.getByRole("button", { name: "Attach existing file" }).click();
  const dialog = page.getByRole("dialog", { name: "Attach an existing file" });
  await dialog.getByRole("button", { name: "Attach Synthetic invoice.pdf" }).click();
  await expect(dialog).toBeHidden();
  await expect(item.getByText("Attachments (1)")).toBeVisible();
  // The compact row shows the attachment count (M5d).
  await expect(item.getByTestId("action-item-files")).toContainText("1 attachment");
  await expect(item.getByTestId("attachment-name")).toHaveText(["Synthetic invoice.pdf"]);
  await expect(item.getByText(/also attached to 1 other record/)).toBeVisible();
  await captureWidths(page, testInfo, "maintenance-attachments");

  // Removing it from the action item keeps the file (still on the event).
  await item.getByRole("button", { name: "Remove" }).click();
  const keep = page.getByRole("alertdialog", { name: "Remove this file from the record?" });
  await expect(keep).toContainText("stays attached to 1 other record");
  await keep.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(keep).toBeHidden();
  await expect(item.getByText("Attachments (0)")).toBeVisible();
  expect((await page.request.get(pdfUrl)).status()).toBe(200);

  // Removing the image's only link deletes the file after an explicit confirmation.
  const eventSection = await openEvent(page);
  await eventSection
    .getByTestId("attachment")
    .filter({ hasText: "IMG_0001.webp" })
    .getByRole("button", { name: "Remove" })
    .click();
  const remove = page.getByRole("alertdialog", { name: "Remove and delete this file?" });
  await expect(remove).toContainText("not attached anywhere else");
  await remove.getByRole("button", { name: "Cancel" }).click();
  await expect(eventSection.getByTestId("attachment")).toHaveCount(2);
  await eventSection
    .getByTestId("attachment")
    .filter({ hasText: "IMG_0001.webp" })
    .getByRole("button", { name: "Remove" })
    .click();
  await page
    .getByRole("alertdialog", { name: "Remove and delete this file?" })
    .getByRole("button", { name: "Remove and delete file" })
    .click();
  await expect(eventSection.getByTestId("attachment")).toHaveCount(1);
  expect((await page.request.get(imageUrl)).status()).toBe(404);

  // Deleting the event states that its last attached file will be deleted too.
  await page.getByRole("button", { name: "Delete event" }).click();
  const deleteDialog = page.getByRole("alertdialog", { name: "Delete this service event?" });
  await expect(deleteDialog).toContainText(
    "1 attached file that is not attached anywhere else will be deleted too."
  );
  await deleteDialog.getByRole("button", { name: "Cancel" }).click();
});

test("explains wrong types, over-size files and a full quota", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await signIn(page, accountEmail("m5b-messages", testInfo));
  const section = await openEvent(page);
  const picker = section.getByLabel("Attach file to this service event");
  const status = section.getByTestId("attachment-status");

  await picker.setInputFiles({
    name: "logo.png",
    mimeType: "image/png",
    buffer: Buffer.from(SYNTHETIC_SVG)
  });
  await expect(status).toHaveText(
    "This file type isn't supported. Attach a PDF, JPEG, PNG or WebP file."
  );
  await picker.setInputFiles({
    name: "IMG_0002.HEIC",
    mimeType: "image/heic",
    buffer: Buffer.from(syntheticHeicHeader())
  });
  await expect(status).toHaveText("HEIC isn't supported — please export the photo as JPEG");
  // An executable renamed to .pdf is refused by its content.
  await picker.setInputFiles({
    name: "invoice.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.concat([Buffer.from([0x4d, 0x5a, 0x90, 0x00]), Buffer.alloc(252)])
  });
  await expect(status).toHaveText(
    "This file type isn't supported. Attach a PDF, JPEG, PNG or WebP file."
  );
  await picker.setInputFiles({
    name: "huge.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.alloc(21 * 1024 * 1024)
  });
  await expect(status).toHaveText("This file is too large. Files can be at most 20 MB.");
  await expect(section.getByTestId("attachment")).toHaveCount(0);

  // The server refuses an over-size body by itself too.
  const base = await vehicleBase(page);
  const origin = new URL(page.url()).origin;
  const events = (await (await page.request.get(`${base}/service-events`)).json()) as {
    data: Array<{ id: string }>;
  };
  const oversize = await page.request.post(`${base}/attachments`, {
    headers: { origin },
    multipart: {
      target: "service_event",
      targetId: events.data[0]?.id ?? "",
      file: {
        name: "huge.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.alloc(21 * 1024 * 1024)
      }
    }
  });
  expect(oversize.status()).toBe(413);
  expect(await oversize.json()).toMatchObject({ error: { code: "file_too_large" } });
  await captureWidths(page, testInfo, "attachment-messages");

  // Quota (test-only 3 MB): a 2 MB file fits, a second does not.
  await page.context().clearCookies();
  await signIn(page, accountEmail("m5b-quota", testInfo));
  const quotaSection = await openEvent(page);
  const quotaPicker = quotaSection.getByLabel("Attach file to this service event");
  await quotaPicker.setInputFiles(pdfFile("Synthetic large scan.pdf", 2 * 1024 * 1024));
  await expect(quotaSection.getByTestId("attachment-status")).toHaveText(
    "Attached Synthetic large scan.pdf."
  );
  await expect(quotaSection.getByTestId("attachment-usage")).toHaveText(
    "PDF, JPEG, PNG or WebP up to 20 MB · 2 MB of 3 MB used"
  );
  await quotaPicker.setInputFiles(pdfFile("Synthetic second scan.pdf", 2 * 1024 * 1024));
  await expect(quotaSection.getByTestId("attachment-status")).toHaveText(
    "There is not enough storage left for this file (2 MB of 3 MB used)."
  );
  await expect(quotaSection.getByTestId("attachment")).toHaveCount(1);
});

test("denies forged cross-tenant attachment identifiers", async ({ page }, testInfo) => {
  await signIn(page, accountEmail("m5b-victim", testInfo));
  const victimBase = await vehicleBase(page);
  const victimOrigin = new URL(page.url()).origin;
  const victimEvents = (await (await page.request.get(`${victimBase}/service-events`)).json()) as {
    data: Array<{ id: string }>;
  };
  const victimEvent = victimEvents.data[0]?.id ?? "";
  const uploaded = await page.request.post(`${victimBase}/attachments`, {
    headers: { origin: victimOrigin },
    multipart: { target: "service_event", targetId: victimEvent, file: pdfFile("Victim.pdf") }
  });
  expect(uploaded.status()).toBe(201);
  const attachmentId = ((await uploaded.json()) as { data: { id: string } }).data.id;
  // Uploads without the exact Origin are refused.
  expect(
    (
      await page.request.post(`${victimBase}/attachments`, {
        multipart: { target: "service_event", targetId: victimEvent, file: pdfFile("NoOrigin.pdf") }
      })
    ).status()
  ).toBe(403);

  await page.context().clearCookies();
  await signIn(page, accountEmail("m5b-attacker", testInfo));
  const origin = new URL(page.url()).origin;
  const ownBase = await vehicleBase(page);
  const ownEvents = (await (await page.request.get(`${ownBase}/service-events`)).json()) as {
    data: Array<{ id: string }>;
  };
  const ownEvent = ownEvents.data[0]?.id ?? "";
  const link = (base: string) => `${base}/attachments/${attachmentId}/links`;

  for (const [label, response, status] of [
    ["list victim vehicle", page.request.get(`${victimBase}/attachments`), 404],
    [
      "download via victim vehicle",
      page.request.get(`${victimBase}/attachments/${attachmentId}/content`),
      404
    ],
    [
      "download via own vehicle",
      page.request.get(`${ownBase}/attachments/${attachmentId}/content`),
      404
    ],
    [
      "list victim record via own vehicle",
      page.request.get(`${ownBase}/attachments?target=service_event&targetId=${victimEvent}`),
      404
    ],
    [
      "link victim file to own event",
      page.request.post(link(ownBase), {
        headers: { origin },
        data: { target: "service_event", targetId: ownEvent }
      }),
      404
    ],
    [
      "link via victim vehicle",
      page.request.post(link(victimBase), {
        headers: { origin },
        data: { target: "service_event", targetId: victimEvent }
      }),
      404
    ],
    [
      "unlink victim file",
      page.request.delete(
        `${link(victimBase)}?target=service_event&targetId=${victimEvent}&confirmFileDeletion=true`,
        { headers: { origin } }
      ),
      404
    ],
    [
      "upload into victim event via own vehicle",
      page.request.post(`${ownBase}/attachments`, {
        headers: { origin },
        multipart: { target: "service_event", targetId: victimEvent, file: pdfFile("Forged.pdf") }
      }),
      404
    ],
    ["malformed identifier", page.request.get(`${ownBase}/attachments/not-a-uuid/content`), 400]
  ] as const) {
    expect((await response).status(), label).toBe(status);
  }

  // The victim still has the file.
  await page.context().clearCookies();
  await signIn(page, accountEmail("m5b-victim", testInfo));
  expect(
    (await page.request.get(`${victimBase}/attachments/${attachmentId}/content`)).status()
  ).toBe(200);
});
