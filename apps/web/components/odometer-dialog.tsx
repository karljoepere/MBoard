"use client";

import { useRef, useState } from "react";

import { OdometerForm } from "@/components/odometer-form";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";

/** Bottom sheet on phones; centred dialog from the `md` breakpoint. */
export const quickDialogClassName =
  "md:inset-x-auto md:bottom-auto md:left-1/2 md:top-1/2 md:w-[min(32rem,calc(100vw-2rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-3xl md:pb-5";

/** "Record odometer", from Quick actions and the Overview's odometer card. */
export function OdometerDialog({
  open,
  vehicleId,
  session,
  onOpenChange,
  onCloseAutoFocus
}: {
  open: boolean;
  vehicleId: string;
  /** A new number per opening starts with an empty form. */
  session: number;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className={quickDialogClassName} onCloseAutoFocus={onCloseAutoFocus}>
        <SheetTitle>Record odometer</SheetTitle>
        <SheetDescription>
          Adds a manual reading with its own time. Existing readings are never overwritten.
        </SheetDescription>
        <OdometerForm key={session} vehicleId={vehicleId} />
      </SheetContent>
    </Sheet>
  );
}

/**
 * The odometer card's own button for a car without BMW data (M12i): "Update", or "Add" before the
 * first reading. The touch area is 44 px; the negative margins keep the card's height.
 */
export function UpdateOdometerButton({
  vehicleId,
  hasReading
}: {
  vehicleId: string;
  hasReading: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = hasReading ? "Update" : "Add";
  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label={`${label} odometer`}
        className="-my-1.5 -mr-2 inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl px-2 text-sm font-semibold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:-my-1"
        onClick={() => {
          setSession((value) => value + 1);
          setOpen(true);
        }}
      >
        {label}
      </button>
      <OdometerDialog
        open={open}
        vehicleId={vehicleId}
        session={session}
        onOpenChange={setOpen}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
      />
    </>
  );
}
