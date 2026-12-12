"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { GALLERY_CAPTION_MAX } from "@mboard/domain";
import { ChevronLeft, ChevronRight, Download, ImagePlus, Star, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { MapPinFilledIcon } from "@/components/icons/map-pin-icon";
import { ConfirmDialog } from "@/components/maintenance/form-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { removeFromAlbum, updateAlbum, updateCaption } from "@/lib/client/gallery-client";
import {
  deletePhotosQuestion,
  photoDateLabel,
  photoPlaceLabel,
  type GalleryAlbumItem,
  type GalleryPhotoItem
} from "@/lib/gallery-presentation";
import { cn } from "@/lib/utils";

type Result = { ok: true } | { ok: false; message: string };

function CaptionEditor({
  vehicleId,
  photo,
  onSaved
}: {
  vehicleId: string;
  photo: GalleryPhotoItem;
  onSaved: (photo: GalleryPhotoItem) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  if (!editing)
    return (
      <div className="space-y-1">
        <p
          className={cn("break-words text-sm", !photo.caption && "text-muted")}
          data-testid="viewer-caption"
        >
          {photo.caption ?? "No caption"}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-3"
          onClick={() => {
            setError(null);
            setEditing(true);
          }}
        >
          {photo.caption ? "Edit caption" : "Add caption"}
        </Button>
      </div>
    );
  return (
    <form
      className="space-y-2"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        const text = String(new FormData(event.currentTarget).get("caption") ?? "");
        setPending(true);
        const result = await updateCaption(vehicleId, photo.id, text.trim() === "" ? null : text);
        setPending(false);
        if (!result.ok) {
          setError(result.message);
          return;
        }
        setEditing(false);
        onSaved(result.data);
      }}
      onKeyDown={(event) => {
        // Escape cancels the edit instead of closing the viewer.
        if (event.key === "Escape") {
          event.stopPropagation();
          setEditing(false);
        }
      }}
    >
      <label className="block text-sm font-medium">
        Caption
        <input
          className={fieldClassName}
          name="caption"
          defaultValue={photo.caption ?? ""}
          maxLength={GALLERY_CAPTION_MAX}
          autoComplete="off"
          autoFocus
          aria-describedby="caption-status"
        />
      </label>
      <div id="caption-status" aria-live="polite" className="text-sm">
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending} aria-busy={pending}>
          {pending ? "Saving…" : "Save caption"}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/**
 * The photo viewer: a dialog (full screen on phones) whose image area does not depend on the
 * photo's shape, so moving between photos never shifts the layout. On phones the viewer itself
 * never scrolls: the info panel takes its content height (at most 60% of the screen, scrolling
 * inside beyond that) and the image area the rest (at least 40%). ←/→ and the Prev/Next buttons
 * move through the loaded photos (loading the next page at the end); Escape closes and focus
 * returns to the photo's tile. The viewer takes focus when it opens, and at either end the
 * button is aria-disabled (dimmed, still focusable), so focus never falls out of the viewer.
 */
export function PhotoViewer({
  vehicleId,
  photo,
  position,
  total,
  albums,
  album,
  canPrevious,
  canNext,
  onPrevious,
  onNext,
  onClose,
  onPhotoChanged,
  onDelete,
  onAddToAlbum,
  onAlbumsChanged,
  onCloseAutoFocus
}: {
  vehicleId: string;
  photo: GalleryPhotoItem;
  /** 1-based position among all photos of the list. */
  position: number;
  total: number;
  albums: GalleryAlbumItem[];
  /** The album page's album, for "Set as album cover". */
  album: GalleryAlbumItem | null;
  canPrevious: boolean;
  canNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
  onPhotoChanged: (photo: GalleryPhotoItem) => void;
  onDelete: () => Promise<Result>;
  onAddToAlbum: () => void;
  /** After a membership or cover change on the server. */
  onAlbumsChanged: (message: string) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const [status, setStatus] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [statusFor, setStatusFor] = useState(photo.id);
  // A status belongs to the photo it was about.
  if (statusFor !== photo.id) {
    setStatusFor(photo.id);
    setStatus(null);
  }
  const photoAlbums = albums.filter((entry) => photo.albumIds.includes(entry.id));
  const placeLabel = photoPlaceLabel(photo);
  const isCover =
    album !== null && album.cover?.photoId === photo.id && album.coverPhotoId === photo.id;

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    // Keys from nested dialogs (confirm, album picker) bubble through React; ignore them.
    if (!event.currentTarget.contains(target)) return;
    if (target.closest("input, textarea, select, [contenteditable='true']")) return;
    if (event.key === "ArrowLeft" && canPrevious) {
      event.preventDefault();
      onPrevious();
    } else if (event.key === "ArrowRight" && canNext) {
      event.preventDefault();
      onNext();
    }
  }

  return (
    <Dialog.Root open onOpenChange={(open) => (open ? undefined : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm" />
        <Dialog.Content
          className="fixed inset-0 z-50 flex h-dvh flex-col overflow-hidden bg-background focus:outline-none md:inset-4 md:h-auto md:rounded-3xl md:border md:border-border lg:flex-row"
          onKeyDown={onKeyDown}
          onOpenAutoFocus={(event) => {
            // The viewer itself takes focus, not a dimmed Previous button at the first photo.
            event.preventDefault();
            (event.target as HTMLElement | null)?.focus();
          }}
          onCloseAutoFocus={onCloseAutoFocus}
          aria-describedby={undefined}
          data-testid="photo-viewer"
        >
          <div
            className="relative isolate flex min-h-[40dvh] flex-1 items-center justify-center overflow-hidden bg-black md:min-h-0 lg:h-full"
            data-testid="viewer-image-area"
          >
            {/*
              Decorative backdrop: the photo's thumbnail (already loaded by the grid) covering the
              image area, blurred, saturated and darkened, instead of black bars. It reaches 80 px
              (twice the blur) past every edge and is scaled 1.1, and the area clips it, so the
              blur's faded edges never show. Black stays until the thumbnail has loaded.
            */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -inset-20 -z-10"
              data-testid="viewer-backdrop"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- the grid's private thumbnail */}
              <img
                key={photo.id}
                src={photo.thumbnailUrl}
                alt=""
                className="size-full scale-110 object-cover [filter:blur(40px)_saturate(1.4)_brightness(0.38)]"
              />
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element -- a private, already optimized photo */}
            <img
              key={photo.id}
              src={photo.fullUrl}
              width={photo.width}
              height={photo.height}
              alt={photo.caption ?? photoDateLabel(photo)}
              className="max-h-full max-w-full object-contain"
              data-testid="viewer-image"
            />
            <Button
              type="button"
              variant="subtle"
              size="icon"
              className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/60 hover:bg-black/80 aria-disabled:cursor-not-allowed aria-disabled:opacity-45"
              aria-label="Previous photo"
              // aria-disabled, not disabled: a focused end button keeps focus, so ←/→ keep working.
              aria-disabled={!canPrevious}
              onClick={() => (canPrevious ? onPrevious() : undefined)}
            >
              <ChevronLeft className="size-6" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="subtle"
              size="icon"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/60 hover:bg-black/80 aria-disabled:cursor-not-allowed aria-disabled:opacity-45"
              aria-label="Next photo"
              aria-disabled={!canNext}
              onClick={() => (canNext ? onNext() : undefined)}
            >
              <ChevronRight className="size-6" aria-hidden="true" />
            </Button>
          </div>
          <div
            className="flex max-h-[60dvh] min-h-0 shrink-0 flex-col gap-5 overflow-y-auto p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:max-h-none md:shrink md:overflow-visible lg:w-96 lg:shrink-0 lg:overflow-y-auto"
            data-testid="viewer-panel"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Dialog.Title className="text-lg font-semibold" data-testid="viewer-date">
                  {photoDateLabel(photo)}
                </Dialog.Title>
                {placeLabel ? (
                  <p
                    className="mt-0.5 flex items-center gap-1.5 text-sm text-foreground"
                    data-testid="viewer-place"
                  >
                    <MapPinFilledIcon className="size-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">
                      <span className="sr-only">Location: </span>
                      {placeLabel}
                    </span>
                  </p>
                ) : null}
                <p className="text-xs text-muted" data-testid="viewer-position">
                  {position} of {total}
                </p>
              </div>
              <Dialog.Close
                className="-mr-2 -mt-2 inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Close"
              >
                <X className="size-5" aria-hidden="true" />
              </Dialog.Close>
            </div>
            <CaptionEditor
              key={photo.id}
              vehicleId={vehicleId}
              photo={photo}
              onSaved={(saved) => {
                onPhotoChanged(saved);
                setStatus({ kind: "info", text: "Caption saved." });
              }}
            />
            <section aria-labelledby="viewer-albums-heading" className="space-y-2">
              <h3 id="viewer-albums-heading" className="text-sm font-semibold">
                Albums
              </h3>
              {photoAlbums.length === 0 ? (
                <p className="text-sm text-muted">Not in an album.</p>
              ) : (
                <ul className="flex flex-wrap gap-2" data-testid="viewer-albums">
                  {photoAlbums.map((entry) => (
                    <li
                      key={entry.id}
                      className="inline-flex min-h-9 max-w-full items-center gap-1 rounded-full border border-border bg-white/[0.04] pl-3 text-sm"
                    >
                      <span className="min-w-0 break-words">{entry.name}</span>
                      <button
                        type="button"
                        className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        aria-label={`Remove from ${entry.name}`}
                        onClick={async () => {
                          const result = await removeFromAlbum(vehicleId, entry.id, [photo.id]);
                          if (!result.ok) {
                            setStatus({ kind: "error", text: result.message });
                            return;
                          }
                          onPhotoChanged({
                            ...photo,
                            albumIds: photo.albumIds.filter((id) => id !== entry.id)
                          });
                          onAlbumsChanged(`Removed from ${entry.name}.`);
                          setStatus({ kind: "info", text: `Removed from ${entry.name}.` });
                        }}
                      >
                        <X className="size-4" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <Button type="button" variant="outline" size="sm" onClick={onAddToAlbum}>
                <ImagePlus className="size-4" aria-hidden="true" />
                Add to album
              </Button>
            </section>
            {album && photo.albumIds.includes(album.id) ? (
              isCover ? (
                <p className="inline-flex items-center gap-2 text-sm text-muted">
                  <Star className="size-4 text-accent" aria-hidden="true" />
                  Album cover
                </p>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="self-start"
                  onClick={async () => {
                    const result = await updateAlbum(vehicleId, album.id, {
                      coverPhotoId: photo.id
                    });
                    if (!result.ok) {
                      setStatus({ kind: "error", text: result.message });
                      return;
                    }
                    onAlbumsChanged("Album cover set.");
                    setStatus({ kind: "info", text: "Album cover set." });
                  }}
                >
                  <Star className="size-4" aria-hidden="true" />
                  Set as album cover
                </Button>
              )
            ) : null}
            <div aria-live="polite" className="min-h-5 text-sm" data-testid="viewer-status">
              {status ? (
                <p
                  role={status.kind === "error" ? "alert" : undefined}
                  className={status.kind === "error" ? "text-danger" : "text-accent"}
                >
                  {status.text}
                </p>
              ) : null}
            </div>
            <div className="mt-auto flex flex-wrap gap-2 border-t border-border/60 pt-4">
              <a
                href={photo.downloadUrl}
                download
                className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
              >
                <Download className="size-4" aria-hidden="true" />
                Download
              </a>
              <ConfirmDialog
                triggerLabel="Delete"
                triggerAccessibleName="Delete photo"
                title="Delete photo"
                description={<p>{deletePhotosQuestion(1)}</p>}
                confirmLabel="Delete photo"
                onConfirm={onDelete}
              />
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
