"use client";

import {
  DEFAULT_GUEST_LINK_EXPIRY_DAYS,
  DEFAULT_GUEST_SCOPE,
  GUEST_LINK_EXPIRY_DAYS,
  GUEST_LINK_NAME_MAX,
  type GuestLinkExpiryDays,
  type GuestLinkStatus,
  type GuestScope
} from "@mboard/domain";
import { Check, Copy, Share2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import {
  ConfirmDialog,
  FormDialog,
  MutationStatus,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/lib/client/use-hydrated";
import { GUEST_SCOPE_OPTIONS } from "@/lib/share-presentation";
import { cn } from "@/lib/utils";

export type ShareableVehicle = {
  id: string;
  model: string;
  albums: Array<{ id: string; name: string; photoCount: string }>;
};

/** A link as the list shows it; every text is ready to display. */
export type GuestLinkItem = {
  id: string;
  name: string;
  /** Only when the owner's links or vehicles are more than one car's. */
  vehicleModel: string | null;
  status: GuestLinkStatus;
  statusText: string;
  includes: string;
  views: string;
};

type Result<T> = { ok: true; data: T } | { ok: false; message: string };

async function send<T>(path: string, init: RequestInit, failure: string): Promise<Result<T>> {
  try {
    const response = await fetch(path, init);
    const body = (await response.json()) as { data?: T; error?: { message?: string } } | null;
    if (response.ok && body?.data !== undefined) return { ok: true, data: body.data };
    return { ok: false, message: body?.error?.message ?? failure };
  } catch {
    return { ok: false, message: failure };
  }
}

function CreatedLink({ url, onDone }: { url: string; onDone: () => void }) {
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const field = useRef<HTMLInputElement>(null);
  return (
    <div className="mt-4 space-y-4" data-testid="created-link">
      <label className="block text-sm font-medium">
        Link
        <input
          ref={field}
          className={cn(fieldClassName, "font-mono text-sm")}
          value={url}
          readOnly
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
        />
      </label>
      <p className="text-sm text-muted">
        Save it now: it&apos;s shown only once. Send one link per person so you can revoke it
        separately.
      </p>
      <p role="status" className="min-h-5 text-sm text-accent">
        {copy === "copied"
          ? "Copied to the clipboard."
          : copy === "failed"
            ? "Couldn't copy it. Select the link and copy it yourself."
            : null}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setCopy("copied");
            } catch {
              setCopy("failed");
              field.current?.focus();
            }
          }}
        >
          {copy === "copied" ? (
            <Check className="size-4" aria-hidden="true" />
          ) : (
            <Copy className="size-4" aria-hidden="true" />
          )}
          {copy === "copied" ? "Copied" : "Copy link"}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

const choiceClassName =
  "flex min-h-11 cursor-pointer items-start gap-3 rounded-xl px-2 py-2.5 text-sm hover:bg-white/[0.04]";
const checkboxClassName = "mt-0.5 size-4 shrink-0 accent-accent";

function NewLinkForm({
  vehicles,
  onCancel,
  onPending,
  onCreated
}: {
  vehicles: ShareableVehicle[];
  onCancel: () => void;
  onPending: (pending: boolean) => void;
  onCreated: (url: string) => void;
}) {
  const [vehicleId, setVehicleId] = useState(vehicles[0]?.id ?? "");
  const [days, setDays] = useState<GuestLinkExpiryDays>(DEFAULT_GUEST_LINK_EXPIRY_DAYS);
  const [scope, setScope] = useState<GuestScope>({ ...DEFAULT_GUEST_SCOPE });
  const [albumIds, setAlbumIds] = useState<string[]>([]);
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const statusId = useId();
  const pending = state.kind === "pending";
  const albums = vehicles.find(({ id }) => id === vehicleId)?.albums ?? [];

  async function create(name: string) {
    setState({ kind: "pending" });
    onPending(true);
    const result = await send<{ url: string }>(
      "/api/v1/guest-links",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, vehicleId, expiresInDays: days, include: scope, albumIds })
      },
      "The link could not be created. Try again."
    );
    onPending(false);
    if (result.ok) onCreated(result.data.url);
    else setState({ kind: "error", message: result.message });
  }

  return (
    <form
      className="mt-4 space-y-5"
      aria-describedby={statusId}
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) void create(String(new FormData(event.currentTarget).get("name") ?? ""));
      }}
    >
      <label className="block text-sm font-medium">
        Name
        <input
          className={fieldClassName}
          name="name"
          maxLength={GUEST_LINK_NAME_MAX}
          placeholder="Buyer – Martin"
          autoComplete="off"
          required
        />
      </label>
      {vehicles.length > 1 ? (
        <label className="block text-sm font-medium">
          Vehicle
          <select
            className={fieldClassName}
            value={vehicleId}
            onChange={(event) => {
              setVehicleId(event.target.value);
              setAlbumIds([]);
            }}
          >
            {vehicles.map((vehicle) => (
              <option key={vehicle.id} value={vehicle.id}>
                {vehicle.model}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <fieldset>
        <legend className="text-sm font-medium">Expires after</legend>
        <div className="mt-2 grid grid-cols-3 gap-1 rounded-xl border border-border p-1">
          {GUEST_LINK_EXPIRY_DAYS.map((choice) => (
            <label
              key={choice}
              className="relative flex min-h-11 cursor-pointer items-center justify-center rounded-lg text-sm font-medium text-muted has-checked:bg-primary has-checked:text-white has-focus-visible:ring-2 has-focus-visible:ring-ring"
            >
              <input
                type="radio"
                name="expiresInDays"
                className="sr-only"
                value={choice}
                checked={days === choice}
                onChange={() => setDays(choice)}
              />
              {choice === 1 ? "1 day" : `${choice} days`}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-sm font-medium">Include</legend>
        <p className="mt-1 text-xs text-muted">
          The car summary (image, model, odometer, current tires) is always included.
        </p>
        <div className="mt-2 grid gap-x-4 sm:grid-cols-2">
          {GUEST_SCOPE_OPTIONS.map(({ key, label, hint, warning }) => {
            const noteId = `${statusId}-${key}`;
            return (
              <label key={key} className={choiceClassName}>
                <input
                  type="checkbox"
                  className={checkboxClassName}
                  checked={scope[key]}
                  aria-label={label}
                  aria-describedby={hint || warning ? noteId : undefined}
                  onChange={(event) => setScope({ ...scope, [key]: event.target.checked })}
                />
                <span className="min-w-0">
                  {label}
                  {hint ? (
                    <span id={noteId} className="text-muted">
                      {" "}
                      {hint}
                    </span>
                  ) : null}
                  {warning ? (
                    <span id={noteId} className="block text-xs text-warning">
                      {warning}
                    </span>
                  ) : null}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-sm font-medium">Photo albums</legend>
        {albums.length === 0 ? (
          <p className="mt-1 text-sm text-muted">This vehicle has no albums.</p>
        ) : (
          <div className="mt-2 grid max-h-48 gap-x-4 overflow-y-auto sm:grid-cols-2">
            {albums.map((album) => (
              <label key={album.id} className={choiceClassName}>
                <input
                  type="checkbox"
                  className={checkboxClassName}
                  checked={albumIds.includes(album.id)}
                  onChange={(event) =>
                    setAlbumIds(
                      event.target.checked
                        ? [...albumIds, album.id]
                        : albumIds.filter((id) => id !== album.id)
                    )
                  }
                />
                <span className="min-w-0 break-words">
                  {album.name} <span className="text-muted">({album.photoCount})</span>
                </span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <MutationStatus id={statusId} state={state} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending ? "Creating…" : "Create link"}
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function NewLink({ vehicles }: { vehicles: ShareableVehicle[] }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        disabled={!hydrated}
        onClick={() => {
          setUrl(null);
          setOpen(true);
        }}
      >
        <Share2 className="size-4" aria-hidden="true" />
        New share link
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(next) => (pending ? undefined : setOpen(next))}
        title={url ? "Your share link" : "New share link"}
        description={
          url
            ? "Anyone with this link can see what you included."
            : "A read-only view of one car. It always shows your current data."
        }
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
      >
        {url ? (
          <CreatedLink url={url} onDone={() => setOpen(false)} />
        ) : (
          <NewLinkForm
            vehicles={vehicles}
            onCancel={() => setOpen(false)}
            onPending={setPending}
            onCreated={(created) => {
              setUrl(created);
              router.refresh();
            }}
          />
        )}
      </FormDialog>
    </>
  );
}

function LinkRow({ link }: { link: GuestLinkItem }) {
  const router = useRouter();
  const working = link.status === "active" || link.status === "paused";

  async function change(path: string, method: "POST" | "DELETE") {
    const result = await send<unknown>(path, { method }, "That didn't work. Try again.");
    if (result.ok) router.refresh();
    return result.ok ? { ok: true as const } : result;
  }

  return (
    <li
      data-testid="guest-link"
      data-status={link.status}
      className="flex flex-wrap items-start justify-between gap-3 p-4"
    >
      <div className="min-w-0 flex-1 basis-56 space-y-0.5 text-sm">
        <p className="break-words font-semibold">{link.name}</p>
        {link.vehicleModel ? <p className="break-words">{link.vehicleModel}</p> : null}
        <p className="break-words text-muted">{link.includes}</p>
        <p className={link.status === "active" ? "text-success" : "text-muted"}>
          {link.statusText}
        </p>
        <p className="text-xs text-muted">{link.views}</p>
      </div>
      {working ? (
        <ConfirmDialog
          key="revoke"
          triggerLabel="Revoke"
          triggerAccessibleName={`Revoke ${link.name}`}
          title={`Revoke ${link.name}?`}
          description={<p>The link stops working immediately.</p>}
          confirmLabel="Revoke link"
          onConfirm={() => change(`/api/v1/guest-links/${link.id}/revoke`, "POST")}
        />
      ) : (
        <ConfirmDialog
          key="remove"
          triggerLabel="Remove"
          triggerAccessibleName={`Remove ${link.name}`}
          title={`Remove ${link.name}?`}
          description={<p>The link no longer works. This only removes it from the list.</p>}
          confirmLabel="Remove from list"
          destructive={false}
          onConfirm={() => change(`/api/v1/guest-links/${link.id}`, "DELETE")}
        />
      )}
    </li>
  );
}

/** Settings › Sharing (M11b): the owner's guest links. */
export function SharingManager({
  links,
  vehicles
}: {
  links: GuestLinkItem[];
  vehicles: ShareableVehicle[];
}) {
  return (
    <div className="space-y-4">
      {vehicles.length > 0 ? (
        <NewLink vehicles={vehicles} />
      ) : (
        <p className="text-sm text-muted">Add a vehicle in My Garage to share it.</p>
      )}
      {links.length === 0 ? (
        <div className="text-sm">
          <p className="font-medium">No share links yet.</p>
          <p className="mt-1 text-muted">
            Create a read-only link to show your car to a buyer or a friend.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {links.map((link) => (
            <LinkRow key={link.id} link={link} />
          ))}
        </ul>
      )}
    </div>
  );
}
