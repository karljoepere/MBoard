import { describe, expect, it, vi } from "vitest";

import type { FileStorage } from "./attachments";
import {
  VehicleDeletionService,
  confirmationMatches,
  type VehicleDeletionRepositoryPort
} from "./vehicle-deletion";

describe("confirmationMatches", () => {
  it("ignores case and surrounding space", () => {
    expect(confirmationMatches("Synthetic M2", "Synthetic M2")).toBe(true);
    expect(confirmationMatches("Synthetic M2", "  synthetic m2\t")).toBe(true);
    expect(confirmationMatches(" Synthetic M2 ", "SYNTHETIC M2")).toBe(true);
    // The same letters composed differently.
    expect(confirmationMatches("Õ1", "Õ1")).toBe(true);
  });

  it("refuses anything else, and an empty text always", () => {
    for (const typed of ["", " ", "Synthetic", "Synthetic M2 x", "Synthetic  M2"])
      expect(confirmationMatches("Synthetic M2", typed), typed).toBe(false);
    expect(confirmationMatches("", "")).toBe(false);
    expect(confirmationMatches("  ", "  ")).toBe(false);
  });
});

describe("VehicleDeletionService", () => {
  const principal = { userId: "owner", email: "owner@example.invalid", role: "member" } as const;

  function service(result: Awaited<ReturnType<VehicleDeletionRepositoryPort["deleteArchived"]>>) {
    const repository = {
      archivedVehicles: vi.fn(),
      deleteArchived: vi.fn(
        async (_owner: string, _vehicle: string, confirm: (model: string) => boolean) =>
          confirm("Synthetic M2")
            ? result
            : ({ ok: false, error: "confirmation_mismatch" } as const)
      )
    };
    const remove = vi.fn(async (key: string) => {
      if (key === "broken") throw new Error("synthetic");
    });
    const log = vi.fn();
    const storage = { delete: remove } as unknown as FileStorage;
    return { service: new VehicleDeletionService(repository, storage, log), remove, log };
  }

  it("deletes the files only after the rows are gone, and survives a file that fails", async () => {
    const {
      service: deletion,
      remove,
      log
    } = service({
      ok: true,
      value: { storageKeys: ["one", "broken", "two"] }
    });
    expect(await deletion.deleteArchived(principal, "vehicle", "synthetic m2")).toEqual({
      ok: true,
      value: null
    });
    expect(remove.mock.calls.map(([key]) => key)).toEqual(["one", "broken", "two"]);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("touches no file when the deletion is refused", async () => {
    const { service: deletion, remove } = service({ ok: false, error: "vehicle_bmw_linked" });
    expect(await deletion.deleteArchived(principal, "vehicle", "Synthetic M2")).toEqual({
      ok: false,
      error: "vehicle_bmw_linked"
    });
    expect(await deletion.deleteArchived(principal, "vehicle", "other")).toEqual({
      ok: false,
      error: "confirmation_mismatch"
    });
    expect(remove).not.toHaveBeenCalled();
  });
});
