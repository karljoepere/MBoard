import { describe, expect, it } from "vitest";

import { currentSetupCardLines, spacersLine, wheelUsedByLines } from "./tire-presentation";

describe("wheel spacers (M6 follow-up)", () => {
  it("shows one value when front and rear match, both when they differ, None without", () => {
    expect(spacersLine(12, 12)).toBe("12 mm");
    expect(spacersLine(12, 15)).toBe("F 12 mm / R 15 mm");
    expect(spacersLine(0, 15)).toBe("F 0 mm / R 15 mm");
    expect(spacersLine(0, 0)).toBe("None");
    expect(spacersLine(12, 15)).not.toContain(" · ");
  });
});

describe("wheels Used by (M6 follow-up)", () => {
  it("lists every referencing set with its status, archived ones included", () => {
    expect(
      wheelUsedByLines([
        { name: "Pirelli P Zero Winter II", status: "on_car" },
        { name: "Michelin X-Ice Snow", status: "archived" }
      ])
    ).toEqual(["Pirelli P Zero Winter II (on car)", "Michelin X-Ice Snow (archived)"]);
    expect(wheelUsedByLines([{ name: "Michelin Pilot Sport 4S", status: "stored" }])).toEqual([
      "Michelin Pilot Sport 4S (stored)"
    ]);
  });

  it("says No tire set only when no set references the wheels", () => {
    expect(wheelUsedByLines([])).toEqual(["No tire set"]);
  });
});

describe("Overview Current tire setup values (M6 follow-up)", () => {
  it("returns the values without their labels; the card shows Tires and Wheels as labels", () => {
    const lines = currentSetupCardLines({
      set: { brand: "Pirelli", model: "P Zero Winter II" },
      wheels: { brand: "Apex", model: "VS-5" },
      distance: { state: "approximate", km: 1140 }
    });
    expect(lines.tires).toBe("Pirelli P Zero Winter II");
    expect(lines.wheels).toBe("Apex VS-5");
    expect(lines.distance).toBe("≈1,140 km on these tires");
    expect(lines.note).toBeNull();
    const unmounted = currentSetupCardLines({
      set: { brand: "Nokian", model: "Hakkapeliitta 10" },
      wheels: null,
      distance: { state: "unknown" }
    });
    expect(unmounted.wheels).toBe("Not mounted on wheels");
    expect(unmounted.distance).toBe("Distance on these tires unknown");
  });
});
