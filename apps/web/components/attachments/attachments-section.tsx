"use client";

import { FileText, ImageIcon, Paperclip } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";

import { ConfirmDialog, FormDialog } from "@/components/maintenance/form-dialog";
import { Button } from "@/components/ui/button";
import type { AttachmentItem, AttachmentPanelData } from "@/lib/attachment-context";
import {
  attachmentKindLabel,
  formatBytes,
  uploadErrorMessage,
  usageLine
} from "@/lib/attachment-presentation";
import {
  ATTACHMENT_ACCEPT,
  IMAGE_ACCEPT,
  precheckFile,
  uploadAttachment,
  type UploadUsage
} from "@/lib/client/attachment-upload";
import { sendJson, vehicleApiPath } from "@/lib/client/maintenance-forms";
import { useReturnFocus } from "@/lib/client/return-focus";
import { formatCalendarDate } from "@/lib/maintenance-presentation";

type UploadState =
  | { kind: "idle" }
  | { kind: "pending"; name: string; progress: number | null }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

function linksQuery(data: AttachmentPanelData, confirm: boolean): string {
  const params = new URLSearchParams({ target: data.target.kind, targetId: data.target.id });
  if (confirm) params.set("confirmFileDeletion", "true");
  return params.toString();
}

function AttachmentRow({
  vehicleId,
  data,
  attachment,
  recordLabel
}: {
  vehicleId: string;
  data: AttachmentPanelData;
  attachment: AttachmentItem;
  recordLabel: string;
}) {
  const router = useRouter();
  const lastLink = attachment.linkCount <= 1;
  const others = attachment.linkCount - 1;
  const meta = `${attachmentKindLabel(attachment.kind)} · ${formatBytes(attachment.byteSize)} · added ${formatCalendarDate(attachment.addedOn)}`;
  return (
    <li data-testid="attachment" className="flex min-w-0 flex-wrap items-center gap-3 p-3">
      {attachment.kind === "image" ? (
        // eslint-disable-next-line @next/next/no-img-element -- private, authenticated image route
        <img
          src={attachment.contentUrl}
          alt=""
          width={48}
          height={48}
          loading="lazy"
          className="size-12 shrink-0 rounded-lg border border-border object-cover"
        />
      ) : (
        <span className="grid size-12 shrink-0 place-items-center rounded-lg border border-border text-muted">
          <FileText className="size-5" aria-hidden="true" />
        </span>
      )}
      <div className="min-w-0 flex-1 basis-40">
        <p className="break-words text-sm font-medium" data-testid="attachment-name">
          {attachment.displayName}
        </p>
        <p className="text-xs text-muted">
          {meta}
          {others > 0 ? ` · also attached to ${others} other record${others === 1 ? "" : "s"}` : ""}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {attachment.kind === "image" ? (
          <a
            href={attachment.contentUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center rounded-xl border border-border px-3 text-sm font-semibold text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`View ${attachment.displayName}`}
          >
            View
          </a>
        ) : (
          <a
            href={attachment.contentUrl}
            download={attachment.displayName}
            className="inline-flex min-h-11 items-center rounded-xl border border-border px-3 text-sm font-semibold text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`Download ${attachment.displayName}`}
          >
            Download
          </a>
        )}
        <ConfirmDialog
          triggerLabel="Remove"
          triggerVariant="ghost"
          title={lastLink ? "Remove and delete this file?" : "Remove this file from the record?"}
          description={
            lastLink ? (
              <p>
                <span className="font-medium text-foreground">{attachment.displayName}</span> is not
                attached anywhere else, so the file will be deleted permanently.
              </p>
            ) : (
              <p>
                <span className="font-medium text-foreground">{attachment.displayName}</span> is
                removed from {recordLabel}. It stays attached to {others} other record
                {others === 1 ? "" : "s"}.
              </p>
            )
          }
          confirmLabel={lastLink ? "Remove and delete file" : "Remove"}
          onConfirm={async () => {
            const result = await sendJson(
              `${vehicleApiPath(vehicleId, "attachments", attachment.id, "links")}?${linksQuery(data, lastLink)}`,
              "DELETE"
            );
            if (!result.ok)
              return {
                ok: false,
                message:
                  result.code === "file_deletion_confirmation_required"
                    ? "This file is no longer attached anywhere else. Reload the page and confirm again."
                    : result.message
              };
            router.refresh();
            return { ok: true };
          }}
        />
      </div>
    </li>
  );
}

function AttachExisting({
  vehicleId,
  data,
  onAttached
}: {
  vehicleId: string;
  data: AttachmentPanelData;
  onAttached: (message: string) => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const { trigger, onCloseAutoFocus } = useReturnFocus(open);
  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        size="sm"
        disabled={data.available.length === 0}
        onClick={() => {
          setError("");
          setOpen(true);
        }}
      >
        Attach existing file
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(next) => (pending ? undefined : setOpen(next))}
        title="Attach an existing file"
        description="Files already stored for this vehicle. The same file is shared, not copied."
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <ul
          className="mt-4 divide-y divide-border rounded-xl border border-border"
          aria-label="Vehicle files"
        >
          {data.available.map((file) => (
            <li key={file.id} className="flex min-w-0 flex-wrap items-center gap-3 p-3">
              {file.kind === "image" ? (
                <ImageIcon className="size-5 shrink-0 text-muted" aria-hidden="true" />
              ) : (
                <FileText className="size-5 shrink-0 text-muted" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1 basis-40">
                <p className="break-words text-sm font-medium">{file.displayName}</p>
                <p className="text-xs text-muted">
                  {attachmentKindLabel(file.kind)} · {formatBytes(file.byteSize)} · added{" "}
                  {formatCalendarDate(file.addedOn)}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                disabled={pending !== null}
                aria-busy={pending === file.id}
                aria-label={`Attach ${file.displayName}`}
                onClick={async () => {
                  setPending(file.id);
                  setError("");
                  const result = await sendJson(
                    vehicleApiPath(vehicleId, "attachments", file.id, "links"),
                    "POST",
                    { target: data.target.kind, targetId: data.target.id }
                  );
                  setPending(null);
                  if (!result.ok) {
                    setError(result.message);
                    return;
                  }
                  setOpen(false);
                  onAttached(`Attached ${file.displayName}.`);
                  router.refresh();
                }}
              >
                {pending === file.id ? "Attaching…" : "Attach"}
              </Button>
            </li>
          ))}
        </ul>
        <div aria-live="polite" className="mt-3 min-h-5 text-sm">
          {error ? (
            <p role="alert" className="text-danger">
              {error}
            </p>
          ) : null}
        </div>
      </FormDialog>
    </>
  );
}

/**
 * Attachments of one record: list (preview/View for images, Download for PDFs), upload with
 * progress, attach an existing file of the same vehicle, and remove with confirmation.
 */
export function AttachmentsSection({
  vehicleId,
  data,
  recordLabel,
  headingLevel = 3,
  collapsible = false,
  id,
  title = "Attachments",
  imagesOnly = false
}: {
  vehicleId: string;
  data: AttachmentPanelData;
  /** For messages, for example "this service event". */
  recordLabel: string;
  headingLevel?: 2 | 3 | 4;
  collapsible?: boolean;
  id?: string;
  /** The section heading (M6: "Photos" on tire sets). */
  title?: string;
  /** Images only (JPEG, PNG, WebP), for tire-set photos; the server enforces the same rule. */
  imagesOnly?: boolean;
}) {
  const router = useRouter();
  const inputId = useId();
  const statusId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<UploadState>({ kind: "idle" });
  const [usage, setUsage] = useState<UploadUsage>(data.usage);
  const pending = state.kind === "pending";
  const Heading = `h${headingLevel}` as const;
  const count = data.attachments.length;
  // A collapsed section starts open when it already holds files; the user can toggle it freely.
  const [initiallyOpen] = useState(count > 0);

  async function upload(file: File) {
    const precheck = precheckFile(file);
    if (!precheck.ok) {
      setState({ kind: "error", message: uploadErrorMessage(precheck.code, undefined, usage) });
      return;
    }
    setState({ kind: "pending", name: file.name, progress: null });
    const outcome = await uploadAttachment(
      { vehicleId, target: data.target.kind, targetId: data.target.id, file },
      (progress) => setState({ kind: "pending", name: file.name, progress })
    );
    if (!outcome.ok) {
      setState({
        kind: "error",
        message: uploadErrorMessage(outcome.code, outcome.message, usage)
      });
      return;
    }
    if (outcome.usage) setUsage(outcome.usage);
    setState({ kind: "success", message: `Attached ${outcome.displayName}.` });
    router.refresh();
  }

  const body = (
    <>
      {count === 0 ? (
        <p className="mt-2 text-sm text-muted">No files attached yet.</p>
      ) : (
        <ul
          className="mt-2 divide-y divide-border rounded-xl border border-border"
          aria-label={`Files attached to ${recordLabel}`}
        >
          {data.attachments.map((attachment) => (
            <AttachmentRow
              key={attachment.id}
              vehicleId={vehicleId}
              data={data}
              attachment={attachment}
              recordLabel={recordLabel}
            />
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          ref={input}
          id={inputId}
          type="file"
          accept={imagesOnly ? IMAGE_ACCEPT : ATTACHMENT_ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-label={`Attach file to ${recordLabel}`}
          aria-describedby={statusId}
          disabled={pending}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void upload(file);
          }}
        />
        <Button
          type="button"
          size="sm"
          disabled={pending}
          aria-busy={pending}
          onClick={() => input.current?.click()}
        >
          <Paperclip className="size-4" aria-hidden="true" />
          {pending ? "Uploading…" : "Attach file"}
        </Button>
        <AttachExisting
          vehicleId={vehicleId}
          data={data}
          onAttached={(message) => setState({ kind: "success", message })}
        />
      </div>
      <p className="mt-2 text-xs text-muted" data-testid="attachment-usage">
        {imagesOnly ? "JPEG, PNG or WebP" : "PDF, JPEG, PNG or WebP"} up to 20 MB ·{" "}
        {usageLine(usage.usedBytes, usage.quotaBytes)}
      </p>
      <div
        id={statusId}
        aria-live="polite"
        className="mt-1 min-h-5 text-sm"
        data-testid="attachment-status"
      >
        {state.kind === "pending" ? (
          <div>
            <p className="break-words">
              Uploading {state.name}
              {state.progress !== null ? ` · ${Math.round(state.progress * 100)}%` : "…"}
            </p>
            <progress
              className="mt-1 h-1.5 w-full max-w-xs accent-accent"
              max={1}
              {...(state.progress !== null ? { value: state.progress } : {})}
              aria-label="Upload progress"
            />
          </div>
        ) : null}
        {state.kind === "success" ? (
          <p className="break-words text-accent">{state.message}</p>
        ) : null}
        {state.kind === "error" ? (
          <p role="alert" className="break-words text-danger">
            {state.message}
          </p>
        ) : null}
      </div>
    </>
  );

  if (collapsible)
    return (
      <details
        className="mt-1"
        data-testid="attachments-section"
        {...(id ? { id } : {})}
        open={initiallyOpen || undefined}
        // A native disclosure works before hydration; a user may open it before React attaches,
        // which is not a rendering error.
        suppressHydrationWarning
      >
        <summary className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm font-semibold text-accent">
          <Paperclip className="size-4" aria-hidden="true" />
          {title} ({count})
        </summary>
        {body}
      </details>
    );
  return (
    <section
      className="mt-4"
      aria-label={`${title} of ${recordLabel}`}
      data-testid="attachments-section"
      {...(id ? { id } : {})}
    >
      <Heading className="text-sm font-semibold">{title}</Heading>
      {body}
    </section>
  );
}
