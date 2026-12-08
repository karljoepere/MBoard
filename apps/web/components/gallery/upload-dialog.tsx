"use client";

import { CheckCircle2, CircleAlert, Upload } from "lucide-react";
import { useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { FormDialog } from "@/components/maintenance/form-dialog";
import { Button } from "@/components/ui/button";
import {
  GALLERY_ACCEPT,
  checkUploadBatch,
  precheckPhoto,
  uploadGalleryPhoto
} from "@/lib/client/gallery-client";
import { formatBytes } from "@/lib/attachment-presentation";
import { galleryUploadErrorMessage, type GalleryAlbumItem } from "@/lib/gallery-presentation";

type RowState =
  | { kind: "waiting" }
  | { kind: "uploading"; progress: number }
  | { kind: "done" }
  | { kind: "error"; message: string }
  | { kind: "skipped"; message: string };

type Row = { key: string; name: string; size: number; state: RowState };

function RowStatus({ state }: { state: RowState }) {
  switch (state.kind) {
    case "waiting":
      return <span className="text-muted">Waiting</span>;
    case "uploading":
      return <span className="text-muted">Uploading {Math.round(state.progress * 100)} %</span>;
    case "done":
      return (
        <span className="inline-flex items-center gap-1 text-accent">
          <CheckCircle2 className="size-4" aria-hidden="true" />
          Uploaded
        </span>
      );
    case "error":
    case "skipped":
      return (
        <span className="inline-flex items-start gap-1 text-danger">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {state.message}
        </span>
      );
  }
}

function UploadBody({
  vehicleId,
  albums,
  albumId,
  onRunningChange,
  onClose
}: {
  vehicleId: string;
  albums: GalleryAlbumItem[];
  albumId: string | null;
  onRunningChange: (running: boolean) => void;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [running, setRunningState] = useState(false);
  const setRunning = (value: boolean) => {
    setRunningState(value);
    onRunningChange(value);
  };
  const [finished, setFinished] = useState(false);

  const update = (key: string, state: RowState) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, state } : row)));

  async function upload(files: File[], target: string | null) {
    const batch: Row[] = files.map((file, index) => ({
      key: `${index}-${file.name}`,
      name: file.name,
      size: file.size,
      state: { kind: "waiting" }
    }));
    setRows(batch);
    setRunning(true);
    setFinished(false);
    let uploaded = 0;
    let stopped = false;
    for (const [index, file] of files.entries()) {
      const row = batch[index];
      if (!row) continue;
      if (stopped) {
        update(row.key, {
          kind: "skipped",
          message: "Not uploaded: your gallery is full."
        });
        continue;
      }
      const precheck = precheckPhoto(file);
      if (!precheck.ok) {
        update(row.key, { kind: "error", message: galleryUploadErrorMessage(precheck.code) });
        continue;
      }
      update(row.key, { kind: "uploading", progress: 0 });
      const outcome = await uploadGalleryPhoto({ vehicleId, file, albumId: target }, (progress) =>
        update(row.key, { kind: "uploading", progress })
      );
      if (outcome.ok) {
        uploaded += 1;
        update(row.key, { kind: "done" });
        continue;
      }
      update(row.key, {
        kind: "error",
        message: galleryUploadErrorMessage(outcome.code, outcome.message)
      });
      // A full gallery stops the remaining files; any other error affects only its own file.
      if (outcome.code === "gallery_quota_exceeded") stopped = true;
    }
    setRunning(false);
    setFinished(true);
    setMessage(
      uploaded === files.length
        ? files.length === 1
          ? "The photo was uploaded."
          : `All ${files.length} photos were uploaded.`
        : `${uploaded} of ${files.length} photos uploaded.`
    );
  }

  return (
    <form
      className="mt-5 space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (running) return;
        const form = new FormData(event.currentTarget);
        const files = form
          .getAll("photos")
          .filter((entry): entry is File => entry instanceof File && entry.name !== "");
        const check = checkUploadBatch(files.length);
        if (!check.ok) {
          setMessage(check.message);
          return;
        }
        const target = String(form.get("albumId") ?? "");
        setMessage(null);
        await upload(files, target === "" ? null : target);
      }}
    >
      <label className="block text-sm font-medium">
        Photos
        <input
          className={`${fieldClassName} file:mr-3 file:rounded-lg file:border-0 file:bg-white/[0.06] file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-foreground`}
          name="photos"
          type="file"
          multiple
          accept={GALLERY_ACCEPT}
          required
          disabled={running}
          aria-describedby="gallery-upload-hint gallery-upload-status"
          onChange={() => {
            if (!running) {
              setRows([]);
              setFinished(false);
              setMessage(null);
            }
          }}
        />
      </label>
      <p id="gallery-upload-hint" className="text-xs text-muted">
        JPEG, PNG or WebP, up to 20 MB each. Choose up to 20 photos at a time.
      </p>
      {albums.length > 0 ? (
        <label className="block text-sm font-medium">
          Album (optional)
          <select
            className={fieldClassName}
            name="albumId"
            defaultValue={albumId ?? ""}
            disabled={running}
          >
            <option value="">No album</option>
            {albums.map((album) => (
              <option key={album.id} value={album.id}>
                {album.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {rows.length > 0 ? (
        <ul
          className="divide-y divide-border/60 rounded-xl border border-border text-sm"
          aria-label="Uploads"
          data-testid="upload-rows"
        >
          {rows.map((row) => (
            <li
              key={row.key}
              className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1 px-3 py-2"
              data-testid="upload-row"
              data-state={row.state.kind}
            >
              <span className="min-w-0 break-all">
                {row.name}
                <span className="ml-2 text-xs text-muted">{formatBytes(row.size)}</span>
              </span>
              <span className="text-xs">
                <RowStatus state={row.state} />
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <div id="gallery-upload-status" aria-live="polite" className="min-h-5 text-sm">
        {message ? <p>{message}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={running} aria-busy={running}>
          <Upload className="size-4" aria-hidden="true" />
          {running ? "Uploading…" : finished ? "Upload more" : "Upload"}
        </Button>
        <Button type="button" variant="outline" disabled={running} onClick={onClose}>
          {finished ? "Done" : "Cancel"}
        </Button>
      </div>
    </form>
  );
}

/**
 * Upload photos: up to 20 per batch, uploaded one at a time with a row per file. An error on one
 * file does not stop the others; a full gallery stops the rest. Closing refreshes the grid.
 */
export function UploadDialog({
  open,
  onOpenChange,
  vehicleId,
  albums,
  albumId,
  onCloseAutoFocus
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vehicleId: string;
  albums: GalleryAlbumItem[];
  /** The album preset (the album page). */
  albumId: string | null;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  // The dialog stays open while a batch is uploading.
  const [running, setRunning] = useState(false);
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && running) return;
        onOpenChange(next);
      }}
      title="Upload photos"
      description="Photos are stored privately as optimized copies without location or camera data. Only the date taken is kept."
      {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
    >
      <UploadBody
        vehicleId={vehicleId}
        albums={albums}
        albumId={albumId}
        onRunningChange={setRunning}
        onClose={() => onOpenChange(false)}
      />
    </FormDialog>
  );
}
