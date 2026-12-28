"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";

import {
  FormDialog,
  MutationStatus,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { Button } from "@/components/ui/button";
import { changeUserAccess } from "@/lib/client/user-access";
import { useHydrated } from "@/lib/client/use-hydrated";

const COPY = {
  withdraw: {
    button: "Withdraw access",
    pending: "Withdrawing…",
    title: "Withdraw access?",
    description: (email: string) => `${email} can't sign in any more, starting now.`,
    points: [
      "They are signed out on every device.",
      "Their guest links stop working and stay revoked.",
      "Their BMW connection is signed out and stops receiving data.",
      "Their vehicles, records and files stay as they are, and you can give access back later."
    ]
  },
  restore: {
    button: "Give access back",
    pending: "Giving access back…",
    title: "Give access back?",
    description: (email: string) => `${email} can sign in again with the same password.`,
    points: [
      "Everything they recorded is still there.",
      "Old guest links stay revoked; they can create new ones.",
      "BMW needs a new sign-in."
    ]
  }
} as const;

/** Administration › Users: one person's button and its confirmation (M12g, ADR-031). */
export function UserAccessButton({
  userId,
  email,
  change
}: {
  userId: string;
  email: string;
  change: "withdraw" | "restore";
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const trigger = useRef<HTMLButtonElement>(null);
  const statusId = useId();
  const copy = COPY[change];
  const pending = state.kind === "pending";
  const danger = change === "withdraw";

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        disabled={!hydrated}
        className={danger ? "border-danger/60 text-danger hover:border-danger" : undefined}
        aria-label={`${copy.button}: ${email}`}
        onClick={() => {
          setState({ kind: "idle" });
          setOpen(true);
        }}
      >
        {copy.button}
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(next) => (pending ? undefined : setOpen(next))}
        title={copy.title}
        description={copy.description(email)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
      >
        <form
          className="mt-4 space-y-4"
          aria-describedby={statusId}
          onSubmit={async (event) => {
            event.preventDefault();
            if (pending) return;
            setState({ kind: "pending" });
            const result = await changeUserAccess(userId, change);
            if (!result.ok) {
              setState({ kind: "error", message: result.message });
              return;
            }
            setOpen(false);
            router.refresh();
          }}
        >
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
            {copy.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
          <MutationStatus id={statusId} state={state} />
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              className={danger ? "bg-danger-strong hover:bg-danger-strong/85" : undefined}
              disabled={pending}
              aria-busy={pending}
            >
              {pending ? copy.pending : copy.button}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
          </div>
        </form>
      </FormDialog>
    </>
  );
}
