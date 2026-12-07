import type { ImportPlan } from "@mboard/domain";
import { describe, expect, it } from "vitest";

import { importAppliedMessage, optionChangeLines, plannedValueText } from "../factory-presentation";

import {
  factEditsBody,
  factsDraft,
  sendArchive,
  sourceAfterEdit,
  type FactSnapshot
} from "./factory-forms";

const STORED: FactSnapshot[] = [
  { key: "engine", label: null, value: "S55", code: null, source: "cardata_archive" },
  {
    key: "paint",
    label: null,
    value: "Long Beach Blue metallic",
    code: "C16",
    source: "cardata_archive"
  },
  { key: "plant", label: null, value: "Leipzig", source: "air_report", code: null },
  { key: "custom", label: "Keys", value: "2", code: null, source: "owner" }
];

function draftWith(change: (draft: ReturnType<typeof factsDraft>) => void) {
  const draft = factsDraft(STORED);
  change(draft);
  return draft;
}

describe("fact edit body", () => {
  it("sends nothing when nothing changed, so CarData facts keep their source", () => {
    expect(factEditsBody(STORED, factsDraft(STORED))).toEqual({ ok: true, value: [] });
  });

  it("sends a changed CarData value with the source after the edit (own entry)", () => {
    const draft = draftWith((d) => {
      const engine = d.standard.find((entry) => entry.key === "engine");
      if (engine) {
        engine.value = "S55B30T0";
        engine.source = sourceAfterEdit(engine.source);
      }
    });
    expect(factEditsBody(STORED, draft)).toEqual({
      ok: true,
      value: [{ key: "engine", value: "S55B30T0", code: null, source: "owner" }]
    });
  });

  it("deletes a cleared fact and adds a new one with the chosen source", () => {
    const draft = draftWith((d) => {
      const plant = d.standard.find((entry) => entry.key === "plant");
      if (plant) plant.value = "  ";
      const power = d.standard.find((entry) => entry.key === "power_kw");
      if (power) {
        power.value = "302";
        power.source = "air_report";
      }
    });
    expect(factEditsBody(STORED, draft)).toEqual({
      ok: true,
      value: [
        { key: "power_kw", value: "302", code: null, source: "air_report" },
        { key: "plant", value: null, source: "air_report" }
      ]
    });
  });

  it("renames an own field as remove plus add, and refuses duplicate or empty labels", () => {
    const renamed = draftWith((d) => {
      const keys = d.custom[0];
      if (keys) keys.label = "Key count";
    });
    expect(factEditsBody(STORED, renamed)).toEqual({
      ok: true,
      value: [
        { key: "custom", label: "Keys", value: null, source: "owner" },
        { key: "custom", label: "Key count", value: "2", source: "owner" }
      ]
    });
    const duplicate = draftWith((d) => {
      d.custom.push({
        draftKey: "x",
        originalLabel: null,
        label: "KEYS",
        value: "3",
        source: "owner"
      });
    });
    expect(factEditsBody(STORED, duplicate)).toEqual({
      ok: false,
      message: "Two own fields cannot have the same label."
    });
    const unlabelled = draftWith((d) => {
      d.custom.push({ draftKey: "y", originalLabel: null, label: "", value: "3", source: "owner" });
    });
    expect(factEditsBody(STORED, unlabelled).ok).toBe(false);
    // A new field left completely empty is ignored.
    const blank = draftWith((d) => {
      d.custom.push({ draftKey: "z", originalLabel: null, label: " ", value: "", source: "owner" });
    });
    expect(factEditsBody(STORED, blank)).toEqual({ ok: true, value: [] });
  });

  it("removes a deleted own field", () => {
    const draft = draftWith((d) => {
      d.custom = [];
    });
    expect(factEditsBody(STORED, draft)).toEqual({
      ok: true,
      value: [{ key: "custom", label: "Keys", value: null, source: "owner" }]
    });
  });
});

describe("archive upload", () => {
  it("posts the file as multipart field `file` with the mode", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const plan = { changes: false } as ImportPlan;
    const result = await sendArchive(
      "vehicle-1",
      new Blob(["<xml/>"]),
      "preview",
      async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ data: { plan } }), { status: 200 });
      }
    );
    expect(result).toEqual({ ok: true, data: { plan } });
    expect(calls[0]?.url).toBe(
      "/api/v1/vehicles/vehicle-1/factory-specification/import?mode=preview"
    );
    expect(calls[0]?.init.body).toBeInstanceOf(FormData);
    expect((calls[0]?.init.body as FormData).get("file")).toBeInstanceOf(Blob);
  });

  it("returns the server's message for a refused archive", async () => {
    const result = await sendArchive("v", new Blob(["x"]), "apply", async () =>
      Response.json(
        { error: { code: "archive_vin_mismatch", message: "Different car." } },
        { status: 422 }
      )
    );
    expect(result).toEqual({
      ok: false,
      status: 422,
      code: "archive_vin_mismatch",
      message: "Different car."
    });
  });
});

describe("import preview text", () => {
  const plan: ImportPlan = {
    facts: [],
    unchangedFacts: 3,
    skippedValues: 0,
    options: {
      added: ["0712", "ZZ01"],
      removed: ["0302"],
      unchanged: 4,
      keptManual: 1,
      ignoredTokens: 0
    },
    image: "replaced",
    changes: true
  };

  it("lists option changes with codes", () => {
    expect(optionChangeLines(plan)).toEqual([
      "2 options added: 0712, ZZ01",
      "1 option no longer in the archive, removed: 0302",
      "5 options already listed"
    ]);
  });

  it("summarizes the applied import", () => {
    expect(importAppliedMessage(plan)).toBe(
      "Import applied: 2 options added, 1 option removed, image updated."
    );
    expect(importAppliedMessage({ ...plan, changes: false })).toBe(
      "Import applied. Nothing had changed."
    );
  });

  it("shows a value with its code", () => {
    expect(plannedValueText({ value: "Long Beach Blue metallic", code: "C16" })).toBe(
      "Long Beach Blue metallic (C16)"
    );
  });
});
