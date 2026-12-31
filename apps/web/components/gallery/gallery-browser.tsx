"use client";

import { ArrowLeft, Check, FolderPlus, ImagePlus, Images, Pencil, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useRef, useState } from "react";

import { ConfirmDialog } from "@/components/maintenance/form-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  deleteAlbum,
  deletePhotos,
  loadPhotoPage,
  removeFromAlbum
} from "@/lib/client/gallery-client";
import { focusPath, returnFocus } from "@/lib/client/return-focus";
import {
  GALLERY_ALBUMS_SHOWN,
  GALLERY_SELECTION_MAX,
  deleteAlbumQuestion,
  deletePhotosQuestion,
  galleryHref,
  galleryUsageFraction,
  galleryUsageLine,
  photoAccessibleName,
  photoCountLabel,
  selectAll,
  toggleSelection,
  viewerNeighbours,
  type GalleryAlbumItem,
  type GalleryPhotoItem,
  type GalleryUsageItem
} from "@/lib/gallery-presentation";
import { pageActionButtonClassName, pageActionRowClassName } from "@/lib/page-actions";
import { cn } from "@/lib/utils";

import { AddPhotosDialog, AlbumNameDialog, AlbumPickerDialog } from "./album-dialogs";
import { PhotoViewer } from "./photo-viewer";
import { UploadDialog } from "./upload-dialog";

export type GalleryData = {
  vehicleId: string;
  /** The album page's album, or `null` for all photos. */
  album: GalleryAlbumItem | null;
  albums: GalleryAlbumItem[];
  usage: GalleryUsageItem;
  /** All photos of the vehicle, or of the album. */
  photoCount: number;
  photos: GalleryPhotoItem[];
  nextCursor: string | null;
  openUpload: boolean;
};

type Dialog =
  | { kind: "upload" }
  | { kind: "new-album" }
  | { kind: "rename" }
  | { kind: "add-photos" }
  | { kind: "picker"; photoIds: string[]; source: "selection" | "viewer" }
  | null;

const GRID_CLASS =
  "grid grid-cols-2 gap-2 min-[360px]:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6";

function AlbumTile({
  album,
  hidden = false,
  first = false
}: {
  album: GalleryAlbumItem;
  hidden?: boolean;
  /** The first tile "Show all albums" revealed; focus moves to it. */
  first?: boolean;
}) {
  return (
    <li hidden={hidden}>
      <Link
        {...(first ? { "data-first-revealed": "true" } : {})}
        href={galleryHref({ album: album.id })}
        className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        data-testid="album-tile"
      >
        <span className="block overflow-hidden rounded-xl border border-border bg-white/[0.03]">
          {album.cover ? (
            /* eslint-disable-next-line @next/next/no-img-element -- a private, already optimized thumbnail */
            <img
              src={album.cover.thumbnailUrl}
              width={album.cover.width}
              height={album.cover.height}
              loading="lazy"
              decoding="async"
              alt=""
              className="aspect-[4/3] w-full object-cover transition-opacity group-hover:opacity-90"
            />
          ) : (
            <span className="flex aspect-[4/3] w-full items-center justify-center text-muted">
              <Images className="size-8" aria-hidden="true" />
            </span>
          )}
        </span>
        <span className="mt-2 block break-words text-sm font-medium">{album.name}</span>
        <span className="block text-xs text-muted">{photoCountLabel(album.photoCount)}</span>
      </Link>
    </li>
  );
}

/**
 * The Gallery (all photos or one album): albums, the photo grid with select mode, the viewer
 * (`?photo=` in the URL, so a reload reopens it) and the upload, album and picker dialogs.
 * Server data arrives through `data`; after a change the page refreshes it.
 */
export function GalleryBrowser({ data }: { data: GalleryData }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { vehicleId, album, albums, usage, photoCount } = data;

  // Loaded photos: the server's pages plus any "Show more" pages, kept across refreshes.
  const [source, setSource] = useState(data);
  const [photos, setPhotos] = useState(data.photos);
  const [cursor, setCursor] = useState(data.nextCursor);
  const [resetOnRefresh, setResetOnRefresh] = useState(false);
  if (source !== data) {
    setSource(data);
    setResetOnRefresh(false);
    if (resetOnRefresh || photos.length <= data.photos.length) {
      setPhotos(data.photos);
      setCursor(data.nextCursor);
    } else {
      const fresh = new Map(data.photos.map((photo) => [photo.id, photo]));
      setPhotos(photos.map((photo) => fresh.get(photo.id) ?? photo));
    }
  }

  // M12c: the first GALLERY_ALBUMS_SHOWN albums in their current order, then "Show all".
  const [allAlbums, setAllAlbums] = useState(false);
  const albumList = useRef<HTMLUListElement>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(data.openUpload ? { kind: "upload" } : null);

  const uploadButton = useRef<HTMLButtonElement>(null);
  const openedFrom = useRef<Element[]>([]);
  const lastViewed = useRef<string | null>(null);

  const albumId = album?.id ?? null;
  const viewerId = searchParams.get("photo");
  const ids = photos.map((photo) => photo.id);
  const viewer = viewerId ? viewerNeighbours(ids, viewerId) : null;
  const viewerPhoto = viewer && viewer.index >= 0 ? (photos[viewer.index] ?? null) : null;

  function refresh(options: { reset?: boolean } = {}) {
    if (options.reset) setResetOnRefresh(true);
    router.refresh();
  }

  function openDialog(next: Dialog) {
    openedFrom.current = focusPath(document.activeElement);
    setDialog(next);
  }

  /** A dialog's close handler: focus goes back to what opened it (`fallback` for a deep link). */
  function restoreFocus(event: Event, fallback: HTMLElement | null = null) {
    event.preventDefault();
    returnFocus(openedFrom.current.length > 0 ? openedFrom.current : focusPath(fallback));
    openedFrom.current = [];
  }

  async function loadMore(): Promise<GalleryPhotoItem[] | null> {
    if (!cursor || loadingMore) return null;
    setLoadingMore(true);
    const result = await loadPhotoPage(vehicleId, { cursor, albumId });
    setLoadingMore(false);
    if (!result.ok) {
      setMessage({ kind: "error", text: result.message });
      return null;
    }
    const known = new Set(ids);
    const added = result.page.photos.filter((photo) => !known.has(photo.id));
    setPhotos((current) => [...current, ...added]);
    setCursor(result.page.nextCursor);
    return added;
  }

  // Viewer URL state: opening pushes `?photo=`, moving and closing replace it.
  function openViewer(id: string) {
    lastViewed.current = id;
    window.history.pushState(null, "", galleryHref({ album: albumId, photo: id }));
  }
  function showPhoto(id: string) {
    lastViewed.current = id;
    window.history.replaceState(null, "", galleryHref({ album: albumId, photo: id }));
  }
  function closeViewer() {
    window.history.replaceState(null, "", galleryHref({ album: albumId }));
  }

  function updatePhoto(next: GalleryPhotoItem) {
    setPhotos((current) => current.map((photo) => (photo.id === next.id ? next : photo)));
  }

  function removePhotos(removed: readonly string[]) {
    const gone = new Set(removed);
    setPhotos((current) => current.filter((photo) => !gone.has(photo.id)));
    setSelected((current) => current.filter((id) => !gone.has(id)));
  }

  function stopSelecting() {
    setSelecting(false);
    setSelected([]);
  }

  const toolbar = selecting ? (
    <div
      className="sticky top-16 z-20 -mx-1 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-raised/95 p-2 shadow-lg backdrop-blur md:top-2"
      role="toolbar"
      aria-label="Selected photos"
      data-testid="selection-toolbar"
    >
      <span className="px-2 text-sm font-semibold tabular-nums" aria-live="polite">
        {selected.length} selected
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={selected.length === 0}
        onClick={() => openDialog({ kind: "picker", photoIds: selected, source: "selection" })}
      >
        Add to album
      </Button>
      {album ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={selected.length === 0}
          onClick={async () => {
            const result = await removeFromAlbum(vehicleId, album.id, selected);
            if (!result.ok) {
              setMessage({ kind: "error", text: result.message });
              return;
            }
            removePhotos(selected);
            setMessage({
              kind: "info",
              text: `Removed ${photoCountLabel(result.data.removed)} from ${album.name}.`
            });
            refresh();
          }}
        >
          Remove from album
        </Button>
      ) : null}
      {selected.length > 0 ? (
        <ConfirmDialog
          triggerLabel="Delete"
          triggerAccessibleName={`Delete ${photoCountLabel(selected.length)}`}
          title={selected.length === 1 ? "Delete photo" : `Delete ${selected.length} photos`}
          description={<p>{deletePhotosQuestion(selected.length)}</p>}
          confirmLabel={selected.length === 1 ? "Delete photo" : `Delete ${selected.length} photos`}
          onConfirm={async () => {
            const count = selected.length;
            const result = await deletePhotos(vehicleId, selected);
            if (!result.ok) return { ok: false, message: result.message };
            removePhotos(selected);
            setMessage({
              kind: "info",
              text: count === 1 ? "The photo was deleted." : `${count} photos were deleted.`
            });
            refresh();
            return { ok: true };
          }}
        />
      ) : (
        <Button type="button" size="sm" variant="outline" disabled>
          Delete
        </Button>
      )}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => {
          const next = selectAll(selected, ids);
          setSelected(next.selected);
          setMessage(
            next.limited
              ? { kind: "error", text: `Select up to ${GALLERY_SELECTION_MAX} photos at a time.` }
              : null
          );
        }}
      >
        Select all on this page
      </Button>
      <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={stopSelecting}>
        Cancel
      </Button>
    </div>
  ) : null;

  const empty = photoCount === 0 && photos.length === 0;

  return (
    <>
      {album ? (
        <Link
          href="/gallery"
          className="mb-3 inline-flex min-h-11 items-center gap-2 rounded-xl text-sm font-medium text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to Gallery
        </Link>
      ) : null}
      <div data-testid="page-actions" className={pageActionRowClassName}>
        <Button
          ref={uploadButton}
          type="button"
          className={pageActionButtonClassName}
          onClick={() => openDialog({ kind: "upload" })}
        >
          <Upload className="size-4" aria-hidden="true" />
          Upload photos
        </Button>
        {album ? (
          <>
            <Button
              type="button"
              variant="outline"
              className={pageActionButtonClassName}
              onClick={() => openDialog({ kind: "add-photos" })}
            >
              <ImagePlus className="size-4" aria-hidden="true" />
              Add photos
            </Button>
            <Button
              type="button"
              variant="outline"
              className={pageActionButtonClassName}
              onClick={() => openDialog({ kind: "rename" })}
            >
              <Pencil className="size-4" aria-hidden="true" />
              Rename
            </Button>
            <ConfirmDialog
              triggerLabel="Delete album"
              triggerClassName={cn(pageActionButtonClassName, "h-11 min-h-11 rounded-xl text-sm")}
              title="Delete album"
              description={<p>{deleteAlbumQuestion(album.name)}</p>}
              confirmLabel="Delete album"
              onConfirm={async () => {
                const result = await deleteAlbum(vehicleId, album.id);
                if (!result.ok) return { ok: false, message: result.message };
                router.push("/gallery");
                return { ok: true };
              }}
            />
          </>
        ) : (
          <Button
            type="button"
            variant="outline"
            className={pageActionButtonClassName}
            onClick={() => openDialog({ kind: "new-album" })}
          >
            <FolderPlus className="size-4" aria-hidden="true" />
            New album
          </Button>
        )}
      </div>

      {!album ? (
        <div className="mb-4 max-w-md" data-testid="gallery-usage">
          <p className="text-sm text-muted">{galleryUsageLine(usage)}</p>
          <div
            className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/[0.06]"
            aria-hidden="true"
          >
            <div
              className="h-full rounded-full bg-accent"
              style={{ width: `${Math.round(galleryUsageFraction(usage) * 1000) / 10}%` }}
            />
          </div>
        </div>
      ) : null}

      <div aria-live="polite" className="mb-3 min-h-5 text-sm" data-testid="gallery-status">
        {message ? (
          <p
            role={message.kind === "error" ? "alert" : undefined}
            className={message.kind === "error" ? "text-danger" : "text-accent"}
          >
            {message.text}
          </p>
        ) : null}
      </div>

      {!album ? (
        <Card
          className="mb-4 p-4 sm:p-5"
          data-testid="albums-card"
          aria-labelledby="albums-heading"
        >
          <h2 id="albums-heading" className="mb-3 text-base font-semibold">
            Albums ({albums.length})
          </h2>
          {albums.length === 0 ? (
            <p className="text-sm text-muted">No albums yet.</p>
          ) : (
            <>
              <ul
                ref={albumList}
                className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6"
              >
                {albums.map((entry, index) => (
                  <AlbumTile
                    key={entry.id}
                    album={entry}
                    hidden={!allAlbums && index >= GALLERY_ALBUMS_SHOWN}
                    first={index === GALLERY_ALBUMS_SHOWN}
                  />
                ))}
              </ul>
              {!allAlbums && albums.length > GALLERY_ALBUMS_SHOWN ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  onClick={() => {
                    setAllAlbums(true);
                    // The button disappears, so the keyboard goes on from the first new album.
                    requestAnimationFrame(() =>
                      albumList.current
                        ?.querySelector<HTMLElement>('[data-first-revealed="true"]')
                        ?.focus()
                    );
                  }}
                >
                  Show all albums ({albums.length})
                </Button>
              ) : null}
            </>
          )}
        </Card>
      ) : null}

      <Card className="p-4 sm:p-5" data-testid="photos-card" aria-labelledby="photos-heading">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 id="photos-heading" className="break-words text-base font-semibold">
              {album ? album.name : `All photos (${photoCount})`}
            </h2>
            {album ? <p className="text-xs text-muted">{photoCountLabel(photoCount)}</p> : null}
          </div>
          {!empty && !selecting ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setSelecting(true)}>
              <Check className="size-4" aria-hidden="true" />
              Select
            </Button>
          ) : null}
        </div>
        {toolbar}
        {empty ? (
          <div className="space-y-1 py-6 text-center text-sm" data-testid="photos-empty">
            <p className="font-medium">
              {album ? "No photos in this album yet." : "No photos yet."}
            </p>
            <p className="text-muted">
              {album
                ? "Upload photos into it, or add photos from your gallery."
                : "Upload photos from your phone or computer."}
            </p>
          </div>
        ) : (
          <ul className={GRID_CLASS} aria-label={album ? `Photos in ${album.name}` : "All photos"}>
            {photos.map((photo) => {
              const checked = selected.includes(photo.id);
              const image = (
                /* eslint-disable-next-line @next/next/no-img-element -- a private, already optimized thumbnail */
                <img
                  src={photo.thumbnailUrl}
                  width={photo.thumbnailWidth}
                  height={photo.thumbnailHeight}
                  loading="lazy"
                  decoding="async"
                  alt=""
                  className="aspect-[4/3] w-full bg-white/[0.03] object-cover"
                />
              );
              const tileClass =
                "relative block w-full overflow-hidden rounded-lg border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";
              return (
                <li key={photo.id}>
                  {selecting ? (
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      aria-label={photoAccessibleName(photo)}
                      className={cn(tileClass, checked && "border-accent ring-2 ring-accent")}
                      data-photo-tile={photo.id}
                      data-testid="photo-tile"
                      onClick={() => {
                        const next = toggleSelection(selected, photo.id);
                        setSelected(next.selected);
                        setMessage(
                          next.limited
                            ? {
                                kind: "error",
                                text: `Select up to ${GALLERY_SELECTION_MAX} photos at a time.`
                              }
                            : null
                        );
                      }}
                    >
                      {image}
                      <span
                        className={cn(
                          "absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-full border-2",
                          checked
                            ? "border-accent bg-accent text-background"
                            : "border-white/80 bg-black/40"
                        )}
                        aria-hidden="true"
                      >
                        {checked ? <Check className="size-4" /> : null}
                      </span>
                    </button>
                  ) : (
                    <a
                      href={galleryHref({ album: albumId, photo: photo.id })}
                      aria-label={photoAccessibleName(photo)}
                      className={tileClass}
                      data-photo-tile={photo.id}
                      data-testid="photo-tile"
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
                          return;
                        event.preventDefault();
                        openViewer(photo.id);
                      }}
                    >
                      {image}
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {cursor ? (
          <div className="mt-4 flex justify-center">
            <Button
              type="button"
              variant="outline"
              disabled={loadingMore}
              aria-busy={loadingMore}
              onClick={() => void loadMore()}
            >
              {loadingMore ? "Loading…" : "Show more"}
            </Button>
          </div>
        ) : null}
      </Card>

      {viewerPhoto && viewer ? (
        <PhotoViewer
          vehicleId={vehicleId}
          photo={viewerPhoto}
          position={viewer.index + 1}
          total={Math.max(photoCount, photos.length)}
          albums={albums}
          album={album}
          canPrevious={viewer.previous !== null}
          canNext={viewer.next !== null || cursor !== null}
          onPrevious={() => {
            if (viewer.previous) showPhoto(viewer.previous);
          }}
          onNext={async () => {
            if (viewer.next) {
              showPhoto(viewer.next);
              return;
            }
            const added = await loadMore();
            const first = added?.[0];
            if (first) showPhoto(first.id);
          }}
          onClose={() => {
            // Also when the viewer was opened by a deep link rather than a tile.
            lastViewed.current = viewerPhoto.id;
            closeViewer();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // Without a tile (the last photo was deleted) the heading above the photos is next.
            returnFocus(
              focusPath(
                document.querySelector(`[data-photo-tile="${lastViewed.current ?? ""}"]`) ??
                  document.getElementById("photos-heading")
              )
            );
          }}
          onPhotoChanged={(changed) => {
            // Removed from the album being shown: it leaves this list and the viewer moves on.
            if (album && !changed.albumIds.includes(album.id)) {
              const next = viewer.next ?? viewer.previous;
              removePhotos([changed.id]);
              if (next) showPhoto(next);
              else closeViewer();
              return;
            }
            updatePhoto(changed);
          }}
          onAlbumsChanged={(text) => {
            setMessage({ kind: "info", text });
            refresh();
          }}
          onAddToAlbum={() =>
            openDialog({ kind: "picker", photoIds: [viewerPhoto.id], source: "viewer" })
          }
          onDelete={async () => {
            const result = await deletePhotos(vehicleId, [viewerPhoto.id]);
            if (!result.ok) return { ok: false, message: result.message };
            const next = viewer.next ?? viewer.previous;
            removePhotos([viewerPhoto.id]);
            if (next) showPhoto(next);
            else closeViewer();
            setMessage({ kind: "info", text: "The photo was deleted." });
            refresh();
            return { ok: true };
          }}
        />
      ) : null}

      <UploadDialog
        open={dialog?.kind === "upload"}
        onOpenChange={(open) => {
          if (open) return;
          setDialog(null);
          // Drop `?upload=1` so a reload does not reopen the dialog; the grid refreshes.
          if (searchParams.get("upload")) closeViewer();
          refresh({ reset: true });
        }}
        vehicleId={vehicleId}
        albums={albums}
        albumId={albumId}
        onCloseAutoFocus={(event) => restoreFocus(event, uploadButton.current)}
      />
      {album ? (
        <>
          <AlbumNameDialog
            open={dialog?.kind === "rename"}
            onOpenChange={(open) => (open ? undefined : setDialog(null))}
            vehicleId={vehicleId}
            album={album}
            onSaved={(saved) => {
              setMessage({ kind: "info", text: `Album renamed to “${saved.name}”.` });
              refresh();
            }}
            onCloseAutoFocus={(event) => restoreFocus(event)}
          />
          <AddPhotosDialog
            open={dialog?.kind === "add-photos"}
            onOpenChange={(open) => (open ? undefined : setDialog(null))}
            vehicleId={vehicleId}
            album={album}
            onAdded={(added) => {
              setMessage({
                kind: "info",
                text:
                  added === 0
                    ? "Those photos were already in the album."
                    : `Added ${photoCountLabel(added)} to ${album.name}.`
              });
              refresh({ reset: true });
            }}
            onCloseAutoFocus={(event) => restoreFocus(event)}
          />
        </>
      ) : (
        <AlbumNameDialog
          open={dialog?.kind === "new-album"}
          onOpenChange={(open) => (open ? undefined : setDialog(null))}
          vehicleId={vehicleId}
          onSaved={(saved) => {
            setMessage({ kind: "info", text: `Album “${saved.name}” created.` });
            refresh();
          }}
          onCloseAutoFocus={(event) => restoreFocus(event)}
        />
      )}
      <AlbumPickerDialog
        open={dialog?.kind === "picker"}
        onOpenChange={(open) => (open ? undefined : setDialog(null))}
        vehicleId={vehicleId}
        albums={albums}
        photoIds={dialog?.kind === "picker" ? dialog.photoIds : []}
        onAdded={(target, added) => {
          const photoIds = dialog?.kind === "picker" ? dialog.photoIds : [];
          setPhotos((current) =>
            current.map((photo) =>
              photoIds.includes(photo.id) && !photo.albumIds.includes(target.id)
                ? { ...photo, albumIds: [...photo.albumIds, target.id] }
                : photo
            )
          );
          setMessage({
            kind: "info",
            text:
              added === 0
                ? `Already in ${target.name}.`
                : `Added ${photoCountLabel(added)} to ${target.name}.`
          });
          if (dialog?.kind === "picker" && dialog.source === "selection") stopSelecting();
          refresh();
        }}
        onCloseAutoFocus={(event) => restoreFocus(event)}
      />
    </>
  );
}
