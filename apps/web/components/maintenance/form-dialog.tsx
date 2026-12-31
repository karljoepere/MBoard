"use client";

import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useReturnFocus } from "@/lib/client/return-focus";
import { cn } from "@/lib/utils";

/** Full-height sheet on phones; centred dialog from the `md` breakpoint (as Record odometer). */
export const formDialogClassName =
  "max-md:top-0 max-md:max-h-dvh max-md:rounded-none md:inset-x-auto md:bottom-auto md:left-1/2 md:top-1/2 md:max-h-[90dvh] md:w-[min(40rem,calc(100vw-2rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-3xl md:pb-5";

export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  onCloseAutoFocus
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  children: ReactNode;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className={formDialogClassName}
        {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
      >
        <SheetTitle>{title}</SheetTitle>
        <SheetDescription>{description}</SheetDescription>
        {children}
      </SheetContent>
    </Sheet>
  );
}

export type MutationState =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "success"; message: string }
  | {
      kind: "error";
      message: string;
      /** The record was saved elsewhere meanwhile: only a reload shows what is stored (M12h). */
      reload?: boolean;
    };

/** A refused or failed request, as the form shows it; every typed value stays. */
export function failedState(failure: { message: string; code?: string }): MutationState {
  return {
    kind: "error",
    message: failure.message,
    ...(failure.code === "record_changed" ? { reload: true } : {})
  };
}

export function MutationStatus({ id, state }: { id: string; state: MutationState }) {
  return (
    <div id={id} aria-live="polite" className="min-h-5 text-sm">
      {state.kind === "success" ? <p className="text-accent">{state.message}</p> : null}
      {state.kind === "error" ? (
        <p role="alert" className="text-danger">
          {state.message}
        </p>
      ) : null}
      {state.kind === "error" && state.reload ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-2"
          onClick={() => window.location.reload()}
        >
          Reload
        </Button>
      ) : null}
    </div>
  );
}

type Confirmation = {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<{ ok: true } | { ok: false; message: string; code?: string }>;
  /** Options between the description and the buttons, for example a checkbox. */
  children?: ReactNode;
};

/**
 * The confirmation on its own, for an action that isn't started by its own button (a row's menu).
 * The action runs only after the explicit confirm button; pending and error states stay inside.
 */
export function ConfirmSheet({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  destructive = true,
  onConfirm,
  children,
  onCloseAutoFocus
}: Confirmation & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const pending = state.kind === "pending";
  const close = () => {
    setState({ kind: "idle" });
    onOpenChange(false);
  };
  return (
    <Sheet open={open} onOpenChange={(next) => (pending || next ? undefined : close())}>
      <SheetContent
        role="alertdialog"
        className={cn(formDialogClassName, "max-md:top-auto max-md:rounded-t-3xl")}
        {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
      >
        <SheetTitle>{title}</SheetTitle>
        <SheetDescription asChild>
          <div className="mt-1 space-y-2 text-sm text-muted">{description}</div>
        </SheetDescription>
        {children ? <div className="mt-3">{children}</div> : null}
        <div className="mt-5 space-y-3">
          <MutationStatus id="confirm-status" state={state} />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={pending}
              aria-busy={pending}
              className={destructive ? "bg-danger-strong hover:bg-danger-strong/85" : undefined}
              onClick={async () => {
                setState({ kind: "pending" });
                const result = await onConfirm();
                if (!result.ok) {
                  setState(failedState(result));
                  return;
                }
                close();
              }}
            >
              {pending ? "Working…" : confirmLabel}
            </Button>
            <Button type="button" variant="outline" disabled={pending} onClick={close}>
              Cancel
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** A confirmation step for edits and deletes, with the button that opens it. */
export function ConfirmDialog({
  triggerLabel,
  triggerAccessibleName,
  triggerVariant = "outline",
  triggerClassName,
  onOpen,
  ...confirmation
}: Confirmation & {
  triggerLabel: string;
  /**
   * A unique accessible name for the trigger when several share the visible label (for example
   * "Delete refuel 2 Apr 2026, 18:40, Circle K Kvissentali"). It should start with the label.
   */
  triggerAccessibleName?: string;
  triggerVariant?: "outline" | "ghost" | "subtle" | "default";
  triggerClassName?: string;
  /** Called each time the dialog opens, for example to reset an option. */
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { trigger, onCloseAutoFocus } = useReturnFocus(open);
  return (
    <>
      <Button
        ref={trigger}
        type="button"
        size="sm"
        variant={triggerVariant}
        className={triggerClassName}
        aria-label={triggerAccessibleName}
        onClick={() => {
          onOpen?.();
          setOpen(true);
        }}
      >
        {triggerLabel}
      </Button>
      <ConfirmSheet
        open={open}
        onOpenChange={setOpen}
        onCloseAutoFocus={onCloseAutoFocus}
        {...confirmation}
      />
    </>
  );
}
