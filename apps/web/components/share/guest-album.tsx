"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";

import { MapPinFilledIcon } from "@/components/icons/map-pin-icon";
import { Button } from "@/components/ui/button";
import { viewerNeighbours } from "@/lib/gallery-presentation";

/** A photo as the guest page shows it: file addresses and ready texts only. */
export type GuestPhotoItem = {
  id: string;
  thumbnailUrl: string;
  fullUrl: string;
  width: number;
  height: number;
  /** The caption and date: the tile's accessible name. */
  name: string;
  caption: string | null;
  date: string;
  place: string | null;
};

/**
 * One album on the guest page: its thumbnails and a simple viewer. ←/→ and the buttons move
 * between its photos, Escape closes and focus returns to the last photo's tile. At either end the
 * button is aria-disabled, not disabled, so a focused button keeps focus and the keys keep working.
 */
export function GuestAlbumPhotos({ name, photos }: { name: string; photos: GuestPhotoItem[] }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const grid = useRef<HTMLUListElement>(null);
  const lastId = useRef<string | null>(null);
  const photo = photos.find(({ id }) => id === openId) ?? null;
  const { index, previous, next } = viewerNeighbours(
    photos.map(({ id }) => id),
    openId ?? ""
  );

  function show(id: string | null) {
    if (id !== null) lastId.current = id;
    setOpenId(id);
  }

  function onKeyDown(event: KeyboardEvent) {
    const target = event.key === "ArrowLeft" ? previous : event.key === "ArrowRight" ? next : null;
    if (target === null) return;
    event.preventDefault();
    show(target);
  }

  return (
    <>
      <ul
        ref={grid}
        className="mt-3 grid grid-cols-2 gap-2 min-[360px]:grid-cols-3 md:grid-cols-4"
        aria-label={`Photos in ${name}`}
      >
        {photos.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              data-photo={item.id}
              aria-label={item.name}
              className="block aspect-square w-full overflow-hidden rounded-xl border border-border bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => show(item.id)}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- a private, already sized thumbnail */}
              <img
                src={item.thumbnailUrl}
                alt=""
                loading="lazy"
                className="size-full object-cover"
              />
            </button>
          </li>
        ))}
      </ul>
      <Dialog.Root open={photo !== null} onOpenChange={(open) => (open ? undefined : show(null))}>
        {photo ? (
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-black/90" />
            <Dialog.Content
              className="fixed inset-0 z-50 flex h-dvh flex-col bg-black focus:outline-none"
              aria-describedby={undefined}
              data-testid="guest-viewer"
              onKeyDown={onKeyDown}
              onOpenAutoFocus={(event) => {
                // The viewer itself takes focus, not a dimmed previous button at the first photo.
                event.preventDefault();
                (event.target as HTMLElement | null)?.focus();
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                if (lastId.current)
                  grid.current
                    ?.querySelector<HTMLElement>(`[data-photo="${CSS.escape(lastId.current)}"]`)
                    ?.focus();
              }}
            >
              <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
                {/* eslint-disable-next-line @next/next/no-img-element -- a private, already optimized photo */}
                <img
                  key={photo.id}
                  src={photo.fullUrl}
                  width={photo.width}
                  height={photo.height}
                  alt={photo.name}
                  className="max-h-full max-w-full object-contain"
                  data-testid="guest-viewer-image"
                />
                <Button
                  type="button"
                  variant="subtle"
                  size="icon"
                  className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/60 hover:bg-black/80 aria-disabled:cursor-not-allowed aria-disabled:opacity-45"
                  aria-label="Previous photo"
                  aria-disabled={previous === null}
                  onClick={() => (previous === null ? undefined : show(previous))}
                >
                  <ChevronLeft className="size-6" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="subtle"
                  size="icon"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/60 hover:bg-black/80 aria-disabled:cursor-not-allowed aria-disabled:opacity-45"
                  aria-label="Next photo"
                  aria-disabled={next === null}
                  onClick={() => (next === null ? undefined : show(next))}
                >
                  <ChevronRight className="size-6" aria-hidden="true" />
                </Button>
              </div>
              <div className="flex max-h-[40dvh] shrink-0 items-start justify-between gap-3 overflow-y-auto bg-background p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
                <div className="min-w-0 space-y-1 text-sm">
                  <Dialog.Title className="font-semibold">{photo.date}</Dialog.Title>
                  {photo.place ? (
                    <p className="flex items-center gap-1.5" data-testid="guest-viewer-place">
                      <MapPinFilledIcon className="size-4 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 break-words">
                        <span className="sr-only">Location: </span>
                        {photo.place}
                      </span>
                    </p>
                  ) : null}
                  {photo.caption ? <p className="break-words">{photo.caption}</p> : null}
                  <p className="text-xs text-muted" data-testid="guest-viewer-position">
                    {index + 1} of {photos.length}
                  </p>
                </div>
                <Dialog.Close
                  className="-mr-2 -mt-2 inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label="Close"
                >
                  <X className="size-5" aria-hidden="true" />
                </Dialog.Close>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        ) : null}
      </Dialog.Root>
    </>
  );
}
