import { MAINTENANCE_CATALOGUE_KEYS as DOMAIN_KEYS } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import { MAINTENANCE_CATALOGUE_KEYS as SCHEMA_KEYS } from "./schema";

describe("maintenance catalogue contract", () => {
  it("keeps the database CHECK keys identical to the domain catalogue", () => {
    expect([...SCHEMA_KEYS]).toEqual([...DOMAIN_KEYS]);
  });
});
