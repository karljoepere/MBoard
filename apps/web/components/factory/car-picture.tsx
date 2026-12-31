"use client";

import type { VehicleImageSource } from "@mboard/domain";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";

import {
  ConfirmDialog,
  MutationStatus,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { Button } from "@/components/ui/button";
import { sendPicture } from "@/lib/client/factory-forms";
import { sendJson, vehicleApiPath } from "@/lib/client/maintenance-forms";

export type StoredPicture = { linkCount: number; source: VehicleImageSource };

function RemovePictureButton({
  vehicleId,
  picture,
  onRemoved
}: {
  vehicleId: string;
  picture: StoredPicture;
  onRemoved: () => void;
}) {
  const router = useRouter();
  const own = picture.source === "owner";
  const others = picture.linkCount - 1;
  const lastLink = others <= 0;
  const noun = own ? "picture" : "image";
  return (
    <ConfirmDialog
      triggerLabel={own ? "Remove" : "Remove image"}
      {...(own ? { triggerAccessibleName: "Remove your picture" } : {})}
      triggerClassName="min-h-11"
      title={own ? "Remove your picture?" : "Remove the BMW image?"}
      description={
        lastLink ? (
          <p>
            {own
              ? "The picture file is deleted. You can upload another one at any time."
              : "The image file is deleted. A later import of the archive adds it again."}
          </p>
        ) : (
          <p>
            The {noun} is removed from the factory specification. The file stays attached to{" "}
            {others} other {others === 1 ? "record" : "records"}.
          </p>
        )
      }
      confirmLabel={lastLink ? "Remove and delete file" : `Remove ${noun}`}
      onConfirm={async () => {
        const query = lastLink ? "?confirmFileDeletion=true" : "";
        const result = await sendJson(
          `${vehicleApiPath(vehicleId, "factory-specification", "image")}${query}`,
          "DELETE"
        );
        if (!result.ok) return { ok: false, message: result.message };
        onRemoved();
        router.refresh();
        return { ok: true };
      }}
    />
  );
}

/**
 * The car's picture in the edit dialog: the archive's (M10a) or the owner's own (M12i, ADR-033).
 * An upload is saved at once, apart from the facts around it.
 */
export function CarPictureSection({
  vehicleId,
  picture
}: {
  vehicleId: string;
  picture: StoredPicture | null;
}) {
  const router = useRouter();
  const ids = useId();
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";
  const own = picture?.source === "owner";

  async function upload(file: File) {
    setState({ kind: "pending" });
    const result = await sendPicture(vehicleId, file);
    setState(
      result.ok
        ? { kind: "success", message: "Picture saved." }
        : { kind: "error", message: result.message }
    );
    if (result.ok) router.refresh();
  }

  return (
    <section
      className="space-y-2 rounded-xl border border-border p-3"
      aria-labelledby={`${ids}-heading`}
      data-testid="edit-picture"
    >
      <h3 id={`${ids}-heading`} className="text-sm font-semibold">
        {picture ? (own ? "Your picture" : "BMW image") : "Picture"}
      </h3>
      {picture ? (
        <p className="text-xs text-muted">
          {own ? "Uploaded by you." : "From the CarData archive. You can use your own instead."}
        </p>
      ) : null}
      <p id={`${ids}-hint`} className="text-xs text-muted">
        PNG or WebP with a transparent background, the car&apos;s nose pointing left.
      </p>
      <p id={`${ids}-sharing`} className="text-xs text-muted">
        Sharing links show this picture too. Hide the plate if others shouldn&apos;t see it.
      </p>
      <input
        ref={input}
        type="file"
        accept="image/png,image/webp"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="picture-file"
        disabled={pending}
        onChange={(event) => {
          const file = event.target.files?.[0];
          // The same file can be chosen again after an error.
          event.target.value = "";
          if (file) void upload(file);
        }}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-h-11"
          disabled={pending}
          aria-busy={pending}
          aria-describedby={`${ids}-hint ${ids}-sharing`}
          {...(picture ? { "aria-label": own ? "Replace your picture" : "Replace the image" } : {})}
          onClick={() => input.current?.click()}
        >
          {pending ? "Uploading…" : picture ? "Replace" : "Upload a picture"}
        </Button>
        {picture ? (
          <RemovePictureButton
            vehicleId={vehicleId}
            picture={picture}
            onRemoved={() => setState({ kind: "success", message: "Picture removed." })}
          />
        ) : null}
      </div>
      <MutationStatus id={`${ids}-status`} state={state} />
    </section>
  );
}
