"use client";

import { GALLERY_ALBUM_NAME_MAX } from "@mboard/domain";
import { Check, FolderPlus, Images } from "lucide-react";
import { useEffect, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import {
  FormDialog,
  MutationStatus,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { Button } from "@/components/ui/button";
import { addToAlbum, createAlbum, loadPhotoPage, updateAlbum } from "@/lib/client/gallery-client";
import {
  GALLERY_SELECTION_MAX,
  photoAccessibleName,
  photoCountLabel,
  toggleSelection,
  type GalleryAlbumItem,
  type GalleryPhotoItem
} from "@/lib/gallery-presentation";
import { cn } from "@/lib/utils";

type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vehicleId: string;
  onCloseAutoFocus?: (event: Event) => void;
};

// Each dialog's body mounts only while the dialog is open, so every opening starts fresh.

function AlbumNameForm({
  vehicleId,
  album,
  onSaved,
  onCancel
}: {
  vehicleId: string;
  album: GalleryAlbumItem | undefined;
  onSaved: (album: GalleryAlbumItem) => void;
  onCancel: () => void;
}) {
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";
  return (
    <form
      className="mt-5 space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
        if (!name) {
          setState({ kind: "error", message: "Enter a name." });
          return;
        }
        setState({ kind: "pending" });
        const result = album
          ? await updateAlbum(vehicleId, album.id, { name })
          : await createAlbum(vehicleId, name);
        if (!result.ok) {
          setState({ kind: "error", message: result.message });
          return;
        }
        onSaved(result.data);
      }}
    >
      <label className="block text-sm font-medium">
        Name
        <input
          className={fieldClassName}
          name="name"
          required
          maxLength={GALLERY_ALBUM_NAME_MAX}
          defaultValue={album?.name ?? ""}
          autoComplete="off"
          aria-describedby="album-name-status"
        />
      </label>
      <MutationStatus id="album-name-status" state={state} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending ? "Saving…" : album ? "Save name" : "Create album"}
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** New album or Rename: one name field; the server refuses a duplicate name per vehicle. */
export function AlbumNameDialog({
  open,
  onOpenChange,
  vehicleId,
  album,
  onSaved,
  onCloseAutoFocus
}: DialogProps & {
  /** The album to rename; absent for a new album. */
  album?: GalleryAlbumItem;
  onSaved: (album: GalleryAlbumItem) => void;
}) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={album ? "Rename album" : "New album"}
      description={
        album
          ? "Give the album a new name."
          : "Albums group photos without copying them. A photo can be in several albums."
      }
      {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
    >
      <AlbumNameForm
        vehicleId={vehicleId}
        album={album}
        onSaved={(saved) => {
          onSaved(saved);
          onOpenChange(false);
        }}
        onCancel={() => onOpenChange(false)}
      />
    </FormDialog>
  );
}

function AlbumPickerBody({
  vehicleId,
  albums,
  photoIds,
  onAdded
}: {
  vehicleId: string;
  albums: GalleryAlbumItem[];
  photoIds: string[];
  onAdded: (album: GalleryAlbumItem, added: number) => void;
}) {
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";

  async function add(album: GalleryAlbumItem) {
    const result = await addToAlbum(vehicleId, album.id, photoIds);
    if (!result.ok) {
      setState({ kind: "error", message: result.message });
      return;
    }
    onAdded(album, result.data.added);
  }

  return (
    <>
      {albums.length > 0 ? (
        <ul className="mt-5 grid gap-2" aria-label="Albums">
          {albums.map((album) => (
            <li key={album.id}>
              <Button
                type="button"
                variant="subtle"
                className="h-auto min-h-12 w-full justify-between px-3 py-2 text-left"
                disabled={pending}
                onClick={async () => {
                  setState({ kind: "pending" });
                  await add(album);
                }}
              >
                <span className="min-w-0 break-words">{album.name}</span>
                <span className="shrink-0 text-xs font-normal text-muted">
                  {photoCountLabel(album.photoCount)}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-5 text-sm text-muted">No albums yet. Create the first one below.</p>
      )}
      <form
        className="mt-5 space-y-3 border-t border-border/60 pt-4"
        onSubmit={async (event) => {
          event.preventDefault();
          if (pending) return;
          const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
          if (!name) {
            setState({ kind: "error", message: "Enter a name for the new album." });
            return;
          }
          setState({ kind: "pending" });
          const created = await createAlbum(vehicleId, name);
          if (!created.ok) {
            setState({ kind: "error", message: created.message });
            return;
          }
          await add(created.data);
        }}
      >
        <label className="block text-sm font-medium">
          New album
          <input
            className={fieldClassName}
            name="name"
            maxLength={GALLERY_ALBUM_NAME_MAX}
            autoComplete="off"
            aria-describedby="album-picker-status"
          />
        </label>
        <Button type="submit" variant="outline" disabled={pending} aria-busy={pending}>
          <FolderPlus className="size-4" aria-hidden="true" />
          Create and add
        </Button>
      </form>
      <div className="mt-3">
        <MutationStatus id="album-picker-status" state={state} />
      </div>
    </>
  );
}

/** "Add to album": an existing album or a new one, for one or several photos. */
export function AlbumPickerDialog({
  open,
  onOpenChange,
  vehicleId,
  albums,
  photoIds,
  onAdded,
  onCloseAutoFocus
}: DialogProps & {
  albums: GalleryAlbumItem[];
  photoIds: string[];
  onAdded: (album: GalleryAlbumItem, added: number) => void;
}) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add to album"
      description={
        photoIds.length === 1
          ? "Choose an album for this photo, or create a new one."
          : `Choose an album for ${photoIds.length} photos, or create a new one.`
      }
      {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
    >
      <AlbumPickerBody
        vehicleId={vehicleId}
        albums={albums}
        photoIds={photoIds}
        onAdded={(album, added) => {
          onAdded(album, added);
          onOpenChange(false);
        }}
      />
    </FormDialog>
  );
}

function AddPhotosBody({
  vehicleId,
  album,
  onAdded,
  onCancel
}: {
  vehicleId: string;
  album: GalleryAlbumItem;
  onAdded: (added: number) => void;
  onCancel: () => void;
}) {
  const [photos, setPhotos] = useState<GalleryPhotoItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [after, setAfter] = useState<{ cursor: string | null } | null>({ cursor: null });
  const [selected, setSelected] = useState<string[]>([]);
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";

  useEffect(() => {
    if (!after) return;
    let cancelled = false;
    void (async () => {
      const result = await loadPhotoPage(vehicleId, { cursor: after.cursor, albumId: null });
      if (cancelled) return;
      setAfter(null);
      if (!result.ok) {
        setState({ kind: "error", message: result.message });
        return;
      }
      setPhotos((current) => {
        const known = new Set((current ?? []).map((photo) => photo.id));
        return [...(current ?? []), ...result.page.photos.filter((photo) => !known.has(photo.id))];
      });
      setCursor(result.page.nextCursor);
    })();
    return () => {
      cancelled = true;
    };
  }, [vehicleId, after]);

  return (
    <>
      <div className="mt-5">
        {photos === null ? (
          <p className="text-sm text-muted" role="status">
            Loading photos…
          </p>
        ) : photos.length === 0 ? (
          <p className="text-sm text-muted">No photos yet. Upload photos first.</p>
        ) : (
          <ul
            className="grid grid-cols-2 gap-2 min-[360px]:grid-cols-3 sm:grid-cols-4"
            aria-label="Gallery photos"
          >
            {photos.map((photo) => {
              const inAlbum = photo.albumIds.includes(album.id);
              const checked = selected.includes(photo.id);
              return (
                <li key={photo.id}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={inAlbum || checked}
                    aria-disabled={inAlbum}
                    aria-label={`${photoAccessibleName(photo)}${inAlbum ? ", already in this album" : ""}`}
                    data-testid="add-photos-tile"
                    className={cn(
                      "relative block w-full overflow-hidden rounded-lg border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                      checked && "border-accent ring-2 ring-accent",
                      inAlbum && "opacity-50"
                    )}
                    onClick={() => {
                      if (inAlbum) return;
                      const next = toggleSelection(selected, photo.id);
                      setSelected(next.selected);
                      setState(
                        next.limited
                          ? {
                              kind: "error",
                              message: `Select up to ${GALLERY_SELECTION_MAX} photos at a time.`
                            }
                          : { kind: "idle" }
                      );
                    }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- a private, already optimized thumbnail */}
                    <img
                      src={photo.thumbnailUrl}
                      width={photo.thumbnailWidth}
                      height={photo.thumbnailHeight}
                      loading="lazy"
                      decoding="async"
                      alt=""
                      className="aspect-[4/3] w-full bg-white/[0.03] object-cover"
                    />
                    {inAlbum || checked ? (
                      <span className="absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-full bg-accent text-background">
                        <Check className="size-4" aria-hidden="true" />
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {cursor ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-3"
            disabled={after !== null}
            onClick={() => setAfter({ cursor })}
          >
            {after !== null ? "Loading…" : "Show more"}
          </Button>
        ) : null}
      </div>
      <div className="mt-5 space-y-3">
        <MutationStatus id="add-photos-status" state={state} />
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={pending || selected.length === 0}
            aria-busy={pending}
            onClick={async () => {
              setState({ kind: "pending" });
              const result = await addToAlbum(vehicleId, album.id, selected);
              if (!result.ok) {
                setState({ kind: "error", message: result.message });
                return;
              }
              onAdded(result.data.added);
            }}
          >
            <Images className="size-4" aria-hidden="true" />
            {selected.length === 0 ? "Add photos" : `Add ${photoCountLabel(selected.length)}`}
          </Button>
          <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </>
  );
}

/** The album page's "Add photos": choose gallery photos that are not in the album yet. */
export function AddPhotosDialog({
  open,
  onOpenChange,
  vehicleId,
  album,
  onAdded,
  onCloseAutoFocus
}: DialogProps & { album: GalleryAlbumItem; onAdded: (added: number) => void }) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add photos"
      description={`Choose photos from your gallery to add to “${album.name}”.`}
      {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
    >
      <AddPhotosBody
        vehicleId={vehicleId}
        album={album}
        onAdded={(added) => {
          onAdded(added);
          onOpenChange(false);
        }}
        onCancel={() => onOpenChange(false)}
      />
    </FormDialog>
  );
}
