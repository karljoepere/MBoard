import { describe, expect, it } from "vitest";

import { HISTORY_IMPORT_NAMESPACE, importIdempotencyKey, uuidV5 } from "./history-import";

describe("history import identifiers", () => {
  it("implements RFC 9562 UUID version 5", () => {
    // RFC 9562 appendix A.4 test vector: the DNS namespace and "www.example.com".
    expect(uuidV5("6ba7b810-9dad-11d1-80b4-00c04fd430c8", "www.example.com")).toBe(
      "2ed6657d-e927-568b-95e1-2665a8aea6a2"
    );
  });

  it("derives a deterministic key per vehicle, record kind and record key", () => {
    const vehicle = "11111111-1111-4111-8111-111111111111";
    const other = "22222222-2222-4222-8222-222222222222";
    const key = importIdempotencyKey(vehicle, "event", "own-1");
    expect(key).toBe(importIdempotencyKey(vehicle, "event", "own-1"));
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(key).toBe(uuidV5(HISTORY_IMPORT_NAMESPACE, `${vehicle}\nevent\nown-1`));
    expect(importIdempotencyKey(other, "event", "own-1")).not.toBe(key);
    expect(importIdempotencyKey(vehicle, "expense", "own-1")).not.toBe(key);
    expect(importIdempotencyKey(vehicle, "event", "own-2")).not.toBe(key);
  });
});
