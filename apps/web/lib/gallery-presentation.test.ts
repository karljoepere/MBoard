import { describe, expect, it } from "vitest";

import {
  GALLERY_SELECTION_MAX,
  deleteAlbumQuestion,
  deletePhotosQuestion,
  formatGalleryDay,
  galleryHref,
  galleryUploadErrorMessage,
  galleryUsageFraction,
  galleryUsageLine,
  photoAccessibleName,
  photoCountLabel,
  photoDateLabel,
  photoPlaceLabel,
  selectAll,
  toggleSelection,
  viewerNeighbours
} from "./gallery-presentation";

const MB = 1024 * 1024;
const QUOTA = 500 * MB;

describe("usage", () => {
  it("shows whole megabytes of the quota, and less than one megabyte as such", () => {
    expect(galleryUsageLine({ usedBytes: 0, quotaBytes: QUOTA })).toBe("Less than 1 MB used");
    expect(galleryUsageLine({ usedBytes: MB - 1, quotaBytes: QUOTA })).toBe("Less than 1 MB used");
    expect(galleryUsageLine({ usedBytes: MB, quotaBytes: QUOTA })).toBe("1 MB of 500 MB used");
    expect(galleryUsageLine({ usedBytes: 118.9 * MB, quotaBytes: QUOTA })).toBe(
      "118 MB of 500 MB used"
    );
    expect(galleryUsageLine({ usedBytes: QUOTA, quotaBytes: QUOTA })).toBe("500 MB of 500 MB used");
  });

  it("fills the bar in proportion, clamped to 0–1", () => {
    expect(galleryUsageFraction({ usedBytes: 0, quotaBytes: QUOTA })).toBe(0);
    expect(galleryUsageFraction({ usedBytes: 250 * MB, quotaBytes: QUOTA })).toBe(0.5);
    expect(galleryUsageFraction({ usedBytes: 600 * MB, quotaBytes: QUOTA })).toBe(1);
  });
});

describe("labels", () => {
  it("labels the date taken or the date added", () => {
    expect(formatGalleryDay("2025-07-12")).toBe("12 Jul 2025");
    expect(photoDateLabel({ date: { kind: "taken", date: "2025-07-12" } })).toBe(
      "Taken 12 Jul 2025"
    );
    expect(photoDateLabel({ date: { kind: "added", date: "2026-12-07" } })).toBe(
      "Added 7 Dec 2026"
    );
  });

  it("shows the place as town and English country name, or nothing", () => {
    expect(photoPlaceLabel({ place: { name: "Tartu", countryCode: "EE" } })).toBe("Tartu, Estonia");
    expect(photoPlaceLabel({ place: { name: "Pärnu", countryCode: "EE" } })).toBe("Pärnu, Estonia");
    expect(photoPlaceLabel({ place: { name: "Helsinki", countryCode: "FI" } })).toBe(
      "Helsinki, Finland"
    );
    expect(photoPlaceLabel({ place: null })).toBeNull();
  });

  it("names tiles by caption and date", () => {
    expect(
      photoAccessibleName({ caption: "Fresh wax", date: { kind: "taken", date: "2025-07-12" } })
    ).toBe("Fresh wax, taken 12 Jul 2025");
    expect(
      photoAccessibleName({ caption: null, date: { kind: "added", date: "2026-12-07" } })
    ).toBe("Photo, added 7 Dec 2026");
  });

  it("counts and asks in plain words", () => {
    expect(photoCountLabel(1)).toBe("1 photo");
    expect(photoCountLabel(42)).toBe("42 photos");
    expect(deletePhotosQuestion(1)).toBe("Delete this photo? It's removed from all albums.");
    expect(deletePhotosQuestion(3)).toBe("Delete 3 photos? They're removed from all albums.");
    expect(deleteAlbumQuestion("Track day")).toBe(
      'Delete the album "Track day"? The photos stay in your gallery.'
    );
  });

  it("explains upload errors, HEIC and the full gallery with the specified messages", () => {
    expect(galleryUploadErrorMessage("heic_unsupported")).toBe(
      "HEIC photos aren't supported. Upload from your iPhone through the browser (it converts to JPEG), or export as JPEG."
    );
    expect(galleryUploadErrorMessage("gallery_quota_exceeded")).toBe(
      "Your gallery is full (500 MB). Delete photos to make room."
    );
    expect(galleryUploadErrorMessage("file_too_large")).toContain("20 MB");
    expect(galleryUploadErrorMessage("something_else", "Server says no.")).toBe("Server says no.");
    expect(galleryUploadErrorMessage("something_else")).toBe(
      "The photo could not be uploaded. Try again."
    );
  });
});

describe("selection", () => {
  it("toggles and stops at the limit", () => {
    expect(toggleSelection([], "a")).toEqual({ selected: ["a"], limited: false });
    expect(toggleSelection(["a", "b"], "a")).toEqual({ selected: ["b"], limited: false });
    const full = Array.from({ length: GALLERY_SELECTION_MAX }, (_, index) => `p${index}`);
    expect(toggleSelection(full, "extra")).toEqual({ selected: full, limited: true });
    expect(toggleSelection(full, "p0").selected).toHaveLength(GALLERY_SELECTION_MAX - 1);
  });

  it("selects all loaded photos up to the limit, keeping the current selection", () => {
    expect(selectAll(["b"], ["a", "b", "c"])).toEqual({
      selected: ["b", "a", "c"],
      limited: false
    });
    const loaded = Array.from({ length: GALLERY_SELECTION_MAX + 5 }, (_, index) => `p${index}`);
    const result = selectAll([], loaded);
    expect(result.limited).toBe(true);
    expect(result.selected).toHaveLength(GALLERY_SELECTION_MAX);
  });
});

describe("viewer and URLs", () => {
  it("finds the previous and next loaded photo", () => {
    expect(viewerNeighbours(["a", "b", "c"], "b")).toEqual({ index: 1, previous: "a", next: "c" });
    expect(viewerNeighbours(["a", "b", "c"], "a")).toEqual({ index: 0, previous: null, next: "b" });
    expect(viewerNeighbours(["a", "b", "c"], "c")).toEqual({ index: 2, previous: "b", next: null });
    expect(viewerNeighbours(["a"], "x")).toEqual({ index: -1, previous: null, next: null });
  });

  it("builds gallery URLs for albums, photos and the upload dialog", () => {
    expect(galleryHref({})).toBe("/gallery");
    expect(galleryHref({ upload: true })).toBe("/gallery?upload=1");
    expect(galleryHref({ album: "al", photo: "ph" })).toBe("/gallery?album=al&photo=ph");
    expect(galleryHref({ album: null, photo: "ph" })).toBe("/gallery?photo=ph");
  });
});
