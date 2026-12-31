import { describe, expect, it } from "vitest";

import {
  OTHER_STATION,
  chipsWithCurrent,
  livePricePerLitre,
  parseLitresInput,
  parseTotalInput,
  refuelBody,
  refuelSavedMessage,
  stationSuggestions,
  type RefuelDraft,
  type StationOption
} from "./fuel-forms";

const draft: RefuelDraft = {
  station: "11111111-1111-4111-8111-111111111111",
  chain: "",
  location: "",
  grade: "98",
  litres: "45.32",
  total: "81.08",
  refuelledAt: "2026-06-05T10:30"
};

describe("refuel form parsing (M7)", () => {
  it("accepts litres with a comma or a point and at most two decimals", () => {
    expect(parseLitresInput("45,32")).toEqual({ ok: true, value: 45.32 });
    expect(parseLitresInput(" 200 ")).toEqual({ ok: true, value: 200 });
    for (const text of ["", "0", "0.00", "200.01", "45.321", "-3", "abc", "1e2"])
      expect(parseLitresInput(text).ok).toBe(false);
  });

  it("accepts a total paid in euros up to €1,000", () => {
    expect(parseTotalInput("81,08")).toEqual({ ok: true, value: 8108 });
    expect(parseTotalInput("0.01")).toEqual({ ok: true, value: 1 });
    expect(parseTotalInput("1000")).toEqual({ ok: true, value: 100_000 });
    for (const text of ["", "0", "1000.01", "12.345", "-1"])
      expect(parseTotalInput(text).ok).toBe(false);
  });

  it("shows the live price per litre only when both values are valid", () => {
    expect(livePricePerLitre("45.32", "81.08")).toBe("€1.789/L");
    expect(livePricePerLitre("40", "70")).toBe("€1.750/L");
    expect(livePricePerLitre("", "81.08")).toBeNull();
    expect(livePricePerLitre("45.32", "")).toBeNull();
  });
});

describe("the odometer with a refuel (M12i)", () => {
  it("is sent only when it is typed, as whole kilometres", () => {
    expect(refuelBody({ ...draft, odometerKm: " 184250 " })).toMatchObject({
      ok: true,
      value: { odometerKm: 184_250 }
    });
    const without = refuelBody({ ...draft, odometerKm: "  " });
    expect(without.ok && "odometerKm" in without.value).toBe(false);
    for (const odometerKm of ["12.5", "-1", "12 km", "12345678"])
      expect(refuelBody({ ...draft, odometerKm })).toEqual({
        ok: false,
        message: "Enter the odometer in whole kilometres, or leave it empty."
      });
  });

  it("says what became of the refuel and of the reading", () => {
    expect(refuelSavedMessage(false, null).message).toBe("Refuel recorded.");
    expect(refuelSavedMessage(false, "recorded").message).toBe(
      "Refuel and odometer reading recorded."
    );
    expect(refuelSavedMessage(false, "duplicate").message).toBe("Refuel recorded.");
    expect(refuelSavedMessage(true, null).message).toBe("This refuel was already recorded.");
    for (const outcome of ["needs_review", "rejected"]) {
      const saved = refuelSavedMessage(false, outcome);
      expect(saved.needsAttention).toBe(true);
      expect(saved.message).toMatch(/^Refuel recorded\. .*My Garage/);
    }
  });
});

describe("refuel request body (M7)", () => {
  it("sends an existing station and converts Tallinn wall time to UTC (summer and winter)", () => {
    expect(refuelBody(draft)).toEqual({
      ok: true,
      value: {
        station: { stationId: draft.station },
        refuelledAt: "2026-06-05T07:30:00.000Z",
        grade: "98",
        litres: 45.32,
        totalCents: 8108
      }
    });
    const winter = refuelBody({ ...draft, refuelledAt: "2026-01-10T08:00" });
    expect(winter.ok && winter.value.refuelledAt).toBe("2026-01-10T06:00:00.000Z");
  });

  it("sends a new station's chain and normalized location", () => {
    const body = refuelBody({
      ...draft,
      station: OTHER_STATION,
      chain: "circle_k",
      location: "  Kvissentali   tee "
    });
    expect(body.ok && body.value.station).toEqual({
      chain: "circle_k",
      location: "Kvissentali tee"
    });
  });

  it("refuses a missing chain, location, amount or time with a message", () => {
    expect(refuelBody({ ...draft, station: OTHER_STATION, chain: "", location: "X" })).toEqual({
      ok: false,
      message: "Choose the station's chain."
    });
    expect(refuelBody({ ...draft, station: OTHER_STATION, chain: "neste", location: " " }).ok).toBe(
      false
    );
    expect(refuelBody({ ...draft, station: "" }).ok).toBe(false);
    expect(refuelBody({ ...draft, litres: "0" }).ok).toBe(false);
    expect(refuelBody({ ...draft, total: "x" }).ok).toBe(false);
    expect(refuelBody({ ...draft, refuelledAt: "" }).ok).toBe(false);
  });
});

const stations: StationOption[] = [
  { id: "a", chain: "neste", location: "Peterburi tee" },
  { id: "b", chain: "neste", location: "Pärnu mnt" },
  { id: "c", chain: "neste", location: "Tartu mnt" },
  { id: "d", chain: "olerex", location: "Pärnu mnt" }
];

describe("station suggestions and chips (M7)", () => {
  it("suggests the chosen chain's locations, prefix matches first", () => {
    expect(stationSuggestions(stations, "", "p")).toEqual([]);
    expect(stationSuggestions(stations, "neste", "").map((s) => s.id)).toEqual(["b", "a", "c"]);
    expect(stationSuggestions(stations, "neste", "TU").map((s) => s.id)).toEqual(["c"]);
    expect(stationSuggestions(stations, "neste", "mnt").map((s) => s.id)).toEqual(["b", "c"]);
    expect(stationSuggestions(stations, "neste", "", 1)).toHaveLength(1);
  });

  it("adds an edited refuel's own station when it is not among the chips", () => {
    const chips = stations.slice(0, 2);
    expect(chipsWithCurrent(chips, stations[0] ?? null)).toEqual(chips);
    expect(chipsWithCurrent(chips, stations[3] ?? null).map((s) => s.id)).toEqual(["d", "a", "b"]);
    expect(chipsWithCurrent(chips, null)).toEqual(chips);
  });
});
