import { ATTACHMENT_MAX_BYTES, type AttachmentRecord } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import {
  attachmentView,
  contentDisposition,
  downloadHeaders,
  parseUpload,
  readBoundedBody,
  streamFrom
} from "./attachment-http";

function streamOf(chunks: Uint8Array[]): {
  stream: ReadableStream<Uint8Array>;
  pulled: () => number;
} {
  let index = 0;
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index];
      index += 1;
      if (!chunk) return controller.close();
      pulled += chunk.byteLength;
      controller.enqueue(chunk);
    }
  });
  return { stream, pulled: () => pulled };
}

const char = (codePoint: number) => String.fromCodePoint(codePoint);

describe("readBoundedBody", () => {
  it("returns the body when it stays within the limit", async () => {
    const { stream } = streamOf([new Uint8Array([1, 2]), new Uint8Array([3])]);
    expect(await readBoundedBody(stream, null, 3)).toEqual({
      ok: true,
      bytes: new Uint8Array([1, 2, 3])
    });
  });

  it("reports an over-size body by counted bytes without keeping it", async () => {
    const { stream } = streamOf([new Uint8Array(4), new Uint8Array(4)]);
    expect(await readBoundedBody(stream, null, 5)).toEqual({ ok: false, reason: "too_large" });
  });

  it("trusts a declared over-size length without buffering, and stops after the allowance", async () => {
    const megabyte = new Uint8Array(1024 * 1024);
    const { stream, pulled } = streamOf(Array.from({ length: 80 }, () => megabyte));
    expect(await readBoundedBody(stream, String(80 * 1024 * 1024), 1024)).toEqual({
      ok: false,
      reason: "too_large"
    });
    // Discarding stopped well before the whole 80 MB body was read.
    expect(pulled()).toBeLessThan(40 * 1024 * 1024);
  });

  it("refuses a missing body", async () => {
    expect(await readBoundedBody(null, null, 10)).toEqual({ ok: false, reason: "missing" });
  });
});

describe("contentDisposition", () => {
  it("encodes UTF-8 names per RFC 5987 with an ASCII fallback", () => {
    expect(contentDisposition("attachment", `Arve ${char(0x00e4)}.pdf`)).toBe(
      "attachment; filename=\"Arve _.pdf\"; filename*=UTF-8''Arve%20%C3%A4.pdf"
    );
    expect(contentDisposition("inline", "it's (1)*.webp")).toBe(
      "inline; filename=\"it's (1)*.webp\"; filename*=UTF-8''it%27s%20%281%29%2A.webp"
    );
  });

  it("makes header injection impossible", () => {
    const hostile = `a"; filename="evil.exe${char(0x0d)}${char(0x0a)}Set-Cookie: x=1;\\.pdf`;
    const value = contentDisposition("attachment", hostile);
    expect(value).not.toMatch(/[\r\n]/);
    const fallback = /filename="([^"]*)"/.exec(value)?.[1] ?? "";
    expect(fallback).not.toMatch(/["\\;]/);
    expect(value.split("filename*=")[1]).not.toMatch(/[\s";]/);
    expect(() => new Headers({ "content-disposition": value })).not.toThrow();
  });
});

const record = (kind: "document" | "image"): AttachmentRecord => ({
  id: "11111111-1111-4111-8111-111111111111",
  ownerId: "owner",
  vehicleId: "22222222-2222-4222-8222-222222222222",
  storageKey: "33333333-3333-4333-8333-333333333333",
  displayName: kind === "document" ? "invoice.pdf" : "photo.webp",
  mediaType: kind === "document" ? "application/pdf" : "image/webp",
  kind,
  byteSize: 10,
  sha256: "a".repeat(64),
  createdAt: new Date("2026-06-01T10:00:00Z"),
  links: []
});

describe("download headers and views", () => {
  it("downloads PDFs, shows images inline and always sends the hardened headers", () => {
    const pdf = downloadHeaders(record("document"), false);
    expect(pdf.get("content-disposition")).toMatch(/^attachment;/);
    expect(pdf.get("content-type")).toBe("application/pdf");
    const image = downloadHeaders(record("image"), false);
    expect(image.get("content-disposition")).toMatch(/^inline;/);
    expect(downloadHeaders(record("image"), true).get("content-disposition")).toMatch(
      /^attachment;/
    );
    for (const headers of [pdf, image]) {
      expect(headers.get("cache-control")).toBe("private, no-store");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("content-security-policy")).toContain("sandbox");
      expect(headers.get("content-security-policy")).toContain("default-src 'none'");
    }
  });

  it("never exposes the storage key, owner or checksum to the browser", () => {
    const view = attachmentView(record("document"));
    expect(JSON.stringify(view)).not.toContain("33333333");
    expect(view).not.toHaveProperty("ownerId");
    expect(view).not.toHaveProperty("sha256");
    expect(view.contentUrl).toBe(
      "/api/v1/vehicles/22222222-2222-4222-8222-222222222222/attachments/11111111-1111-4111-8111-111111111111/content"
    );
  });

  it("streams stored chunks", async () => {
    async function* chunks() {
      yield new Uint8Array([1]);
      yield new Uint8Array([2, 3]);
    }
    const body = new Uint8Array(await new Response(streamFrom(chunks())).arrayBuffer());
    expect([...body]).toEqual([1, 2, 3]);
  });
});

function uploadRequest(form: FormData | string, contentType?: string): Request {
  return new Request("http://127.0.0.1:3100/api/v1/vehicles/x/attachments", {
    method: "POST",
    body: form,
    ...(contentType ? { headers: { "content-type": contentType } } : {})
  });
}

describe("parseUpload", () => {
  const targetId = "44444444-4444-4444-8444-444444444444";

  it("parses one file with its target", async () => {
    const form = new FormData();
    form.set("target", "service_event");
    form.set("targetId", targetId);
    form.set("file", new File([new Uint8Array([1, 2, 3])], "a.pdf"));
    const parsed = await parseUpload(uploadRequest(form));
    expect(parsed).toMatchObject({
      ok: true,
      target: { kind: "service_event", id: targetId },
      originalName: "a.pdf"
    });
  });

  it("refuses a wrong target, a missing or second file and non-multipart bodies", async () => {
    const bad = new FormData();
    bad.set("target", "vehicle");
    bad.set("targetId", targetId);
    bad.set("file", new File(["x"], "a.pdf"));
    expect((await parseUpload(uploadRequest(bad))).ok).toBe(false);
    const two = new FormData();
    two.set("target", "expense");
    two.set("targetId", targetId);
    two.append("file", new File(["x"], "a.pdf"));
    two.append("file", new File(["y"], "b.pdf"));
    expect((await parseUpload(uploadRequest(two))).ok).toBe(false);
    const json = await parseUpload(uploadRequest("{}", "application/json"));
    expect(json.ok).toBe(false);
    if (!json.ok) expect(json.response.status).toBe(400);
  });

  it("answers 413 for a file above 20 MB", async () => {
    const form = new FormData();
    form.set("target", "expense");
    form.set("targetId", targetId);
    form.set("file", new File([new Uint8Array(ATTACHMENT_MAX_BYTES + 1)], "big.pdf"));
    const parsed = await parseUpload(uploadRequest(form));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.response.status).toBe(413);
      expect(await parsed.response.json()).toMatchObject({ error: { code: "file_too_large" } });
    }
  });
});
