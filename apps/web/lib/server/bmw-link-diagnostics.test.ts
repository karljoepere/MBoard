import { BmwProviderError } from "@mboard/integrations";
import { describe, expect, it, vi } from "vitest";

import {
  authorizationLinkClaimUnavailable,
  classifyBmwLinkError,
  writeBmwLinkDiagnostic
} from "./bmw-link-diagnostics";

describe("BMW link diagnostics", () => {
  it("maps provider failures to actionable sanitized API failures", () => {
    const cases = [
      [
        new BmwProviderError("container_required", "provider detail", undefined, {
          containerCount: 2,
          activeContainerCount: 1,
          deletedContainerCount: 1,
          minimumMissingDescriptorCount: 2,
          missingAllowlistedDescriptors: ["descriptor.a", "descriptor.b"]
        }),
        "bmw_container_required",
        "container_required"
      ],
      [
        new BmwProviderError("invalid_response", "provider detail"),
        "bmw_invalid_response",
        "provider_response"
      ],
      [
        new BmwProviderError("unauthorized", "provider detail"),
        "bmw_authorization_failed",
        "authorization_failure"
      ],
      [
        new BmwProviderError("local_quota_exhausted", "provider detail", 120),
        "bmw_quota_exhausted",
        "quota_exhaustion"
      ],
      [
        new BmwProviderError("container_creation_uncertain", "provider detail"),
        "bmw_container_creation_uncertain",
        "container_creation_uncertain"
      ]
    ] as const;

    for (const [error, code, category] of cases) {
      expect(classifyBmwLinkError(error, "inspect_or_create_container")).toMatchObject({
        code,
        category
      });
    }
  });

  it("distinguishes authorization-link claims, container claims, and database failures", () => {
    expect(authorizationLinkClaimUnavailable()).toMatchObject({
      code: "bmw_link_claim_unavailable",
      category: "claim_failure"
    });
    expect(
      classifyBmwLinkError(new Error("container_operation_busy"), "claim_container_operation")
    ).toMatchObject({ code: "bmw_container_claim_failed", category: "claim_failure" });
    expect(
      classifyBmwLinkError(new Error("unfiltered database detail"), "claim_container_operation")
    ).toMatchObject({ code: "bmw_link_database_failed", category: "database_failure" });
    expect(
      classifyBmwLinkError(new Error("sensitive database detail"), "persist_vehicle_link")
    ).toMatchObject({ code: "bmw_link_database_failed", category: "database_failure" });
  });

  it("logs only the allowlisted stage, category, codes, counts, and descriptor names", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const failure = classifyBmwLinkError(
      new BmwProviderError("container_required", "secret provider message", undefined, {
        containerCount: 1,
        activeContainerCount: 1,
        deletedContainerCount: 0,
        minimumMissingDescriptorCount: 1,
        missingAllowlistedDescriptors: ["vehicle.vehicle.travelledDistance"]
      }),
      "inspect_or_create_container"
    );
    writeBmwLinkDiagnostic("inspect_or_create_container", failure);
    const output = String(write.mock.calls[0]?.[0]);
    expect(JSON.parse(output)).toMatchObject({
      event: "bmw_vehicle_link_failed",
      stage: "inspect_or_create_container",
      category: "container_required",
      apiCode: "bmw_container_required",
      containerCompatibility: { containerCount: 1, activeContainerCount: 1 }
    });
    expect(output).not.toContain("secret provider message");
    expect(output).not.toContain("token");
    write.mockRestore();
  });
});
