"use client";

import {
  Camera,
  CircleDollarSign,
  ClipboardPlus,
  Fuel,
  Gauge,
  ListTodo,
  Repeat2
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { QuickRefuelDialog } from "@/components/fuel/launchers";
import { QuickRecordDialog, type QuickRecordKind } from "@/components/maintenance/quick-record";
import { QuickTireSwitchDialog } from "@/components/tires/quick-switch";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger
} from "@/components/ui/sheet";
import {
  localDateTimeInputValue,
  odometerOutcomeMessage,
  odometerRequestBody,
  submitOdometerReading
} from "@/lib/client/odometer-submission";

const recordActions = [
  {
    icon: ClipboardPlus,
    kind: "maintenance",
    label: "Log maintenance",
    detail: "Completed work, schedules and cost"
  },
  { icon: CircleDollarSign, kind: "expense", label: "Add expense", detail: "One payment" },
  { icon: ListTodo, kind: "action", label: "Add action item", detail: "An issue or task" }
] as const satisfies ReadonlyArray<{ kind: QuickRecordKind; [key: string]: unknown }>;

/** Bottom sheet on phones; centred dialog from the `md` breakpoint. */
const dialogClassName =
  "md:inset-x-auto md:bottom-auto md:left-1/2 md:top-1/2 md:w-[min(32rem,calc(100vw-2rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-3xl md:pb-5";

type SubmissionState =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

function RecordOdometerForm({ vehicleId }: { vehicleId: string }) {
  const router = useRouter();
  const [state, setState] = useState<SubmissionState>({ kind: "idle" });
  const [defaultMeasuredAt] = useState(() => localDateTimeInputValue(new Date()));
  const pending = state.kind === "pending";

  return (
    <form
      className="mt-5 space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        const formElement = event.currentTarget;
        const form = new FormData(formElement);
        const body = odometerRequestBody(
          String(form.get("km") ?? ""),
          String(form.get("measuredAt") ?? "")
        );
        if (!body) {
          setState({ kind: "error", message: "Enter the kilometres and the measurement time." });
          return;
        }
        setState({ kind: "pending" });
        const result = await submitOdometerReading(vehicleId, body);
        if (!result.ok) {
          setState({ kind: "error", message: result.message });
          return;
        }
        setState({ kind: "success", message: odometerOutcomeMessage(result.outcome) });
        const kmInput = formElement.elements.namedItem("km");
        if (kmInput instanceof HTMLInputElement) kmInput.value = "";
        router.refresh();
      }}
    >
      <label className="block text-sm font-medium">
        Kilometres
        <input
          className={fieldClassName}
          name="km"
          type="number"
          inputMode="numeric"
          min="0"
          step="1"
          required
          aria-describedby="record-odometer-status"
        />
      </label>
      <label className="block text-sm font-medium">
        Measured at
        <input
          className={fieldClassName}
          name="measuredAt"
          type="datetime-local"
          defaultValue={defaultMeasuredAt}
          required
        />
      </label>
      <div id="record-odometer-status" aria-live="polite" className="min-h-5 text-sm">
        {state.kind === "success" ? <p className="text-accent">{state.message}</p> : null}
        {state.kind === "error" ? (
          <p role="alert" className="text-danger">
            {state.message}
          </p>
        ) : null}
      </div>
      <Button type="submit" disabled={pending} aria-busy={pending}>
        {pending ? "Saving…" : "Save reading"}
      </Button>
    </form>
  );
}

export function QuickActionsMenu({
  vehicleId,
  triggerClassName,
  triggerLabel,
  children
}: {
  vehicleId: string | null;
  triggerClassName: string;
  triggerLabel?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [odometerOpen, setOdometerOpen] = useState(false);
  const [odometerSession, setOdometerSession] = useState(0);
  const [recordKind, setRecordKind] = useState<QuickRecordKind | null>(null);
  const [recordSession, setRecordSession] = useState(0);
  const [tireOpen, setTireOpen] = useState(false);
  const [tireSession, setTireSession] = useState(0);
  const [refuelOpen, setRefuelOpen] = useState(false);
  const [refuelSession, setRefuelSession] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Set while the menu closes to open a follow-up dialog, so focus moves there, not to the trigger.
  const openingOdometer = useRef(false);
  const navigatingToGallery = useRef(false);

  return (
    <>
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetTrigger asChild>
          <button
            ref={triggerRef}
            className={triggerClassName}
            aria-label={triggerLabel}
            type="button"
          >
            {children}
          </button>
        </SheetTrigger>
        <SheetContent
          className={dialogClassName}
          onCloseAutoFocus={(event) => {
            // Focus moves into the odometer dialog instead of back to the trigger.
            if (openingOdometer.current) event.preventDefault();
            // Focus moves to the Gallery's upload dialog after the navigation (one-shot).
            if (navigatingToGallery.current) {
              navigatingToGallery.current = false;
              event.preventDefault();
            }
          }}
        >
          <SheetTitle>Quick actions</SheetTitle>
          <SheetDescription>
            Record a new entry for the selected vehicle. More actions will be added over time.
          </SheetDescription>
          <div className="mt-5 grid gap-2">
            <Button
              type="button"
              variant="subtle"
              className="h-auto min-h-14 justify-start px-3 py-2 text-left"
              disabled={vehicleId === null}
              title={vehicleId === null ? "Add or select a vehicle first" : undefined}
              onClick={() => {
                openingOdometer.current = true;
                setOdometerSession((session) => session + 1);
                setMenuOpen(false);
                setOdometerOpen(true);
              }}
            >
              <Gauge className="size-5 shrink-0 text-accent" aria-hidden="true" />
              <span>
                <span className="block">Record odometer</span>
                <span className="block text-[10px] font-normal text-muted">
                  {vehicleId === null
                    ? "Add or select a vehicle first"
                    : "Manual reading for the selected vehicle"}
                </span>
              </span>
            </Button>
            {recordActions.map(({ icon: Icon, kind, label, detail }) => (
              <Button
                key={kind}
                type="button"
                variant="subtle"
                className="h-auto min-h-14 justify-start px-3 py-2 text-left"
                disabled={vehicleId === null}
                title={vehicleId === null ? "Add or select a vehicle first" : undefined}
                onClick={() => {
                  openingOdometer.current = true;
                  setRecordSession((session) => session + 1);
                  setMenuOpen(false);
                  setRecordKind(kind);
                }}
              >
                <Icon className="size-5 shrink-0 text-accent" aria-hidden="true" />
                <span>
                  <span className="block">{label}</span>
                  <span className="block text-[10px] font-normal text-muted">
                    {vehicleId === null ? "Add or select a vehicle first" : detail}
                  </span>
                </span>
              </Button>
            ))}
            <Button
              type="button"
              variant="subtle"
              className="h-auto min-h-14 justify-start px-3 py-2 text-left"
              disabled={vehicleId === null}
              title={vehicleId === null ? "Add or select a vehicle first" : undefined}
              onClick={() => {
                openingOdometer.current = true;
                setTireSession((session) => session + 1);
                setMenuOpen(false);
                setTireOpen(true);
              }}
            >
              <Repeat2 className="size-5 shrink-0 text-accent" aria-hidden="true" />
              <span>
                <span className="block">Tire switch</span>
                <span className="block text-[10px] font-normal text-muted">
                  {vehicleId === null ? "Add or select a vehicle first" : "Mount another tire set"}
                </span>
              </span>
            </Button>
            <Button
              type="button"
              variant="subtle"
              className="h-auto min-h-14 justify-start px-3 py-2 text-left"
              disabled={vehicleId === null}
              title={vehicleId === null ? "Add or select a vehicle first" : undefined}
              onClick={() => {
                openingOdometer.current = true;
                setRefuelSession((session) => session + 1);
                setMenuOpen(false);
                setRefuelOpen(true);
              }}
            >
              <Fuel className="size-5 shrink-0 text-accent" aria-hidden="true" />
              <span>
                <span className="block">Add refuel</span>
                <span className="block text-[10px] font-normal text-muted">
                  {vehicleId === null ? "Add or select a vehicle first" : "Litres and total paid"}
                </span>
              </span>
            </Button>
            <Button
              type="button"
              variant="subtle"
              className="h-auto min-h-14 justify-start px-3 py-2 text-left"
              disabled={vehicleId === null}
              title={vehicleId === null ? "Add or select a vehicle first" : undefined}
              onClick={() => {
                // The Gallery's upload dialog opens from the URL and takes focus there.
                navigatingToGallery.current = true;
                setMenuOpen(false);
                router.push("/gallery?upload=1");
              }}
            >
              <Camera className="size-5 shrink-0 text-accent" aria-hidden="true" />
              <span>
                <span className="block">Add photo</span>
                <span className="block text-[10px] font-normal text-muted">
                  {vehicleId === null ? "Add or select a vehicle first" : "Upload to the gallery"}
                </span>
              </span>
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      {vehicleId !== null ? (
        <Sheet open={odometerOpen} onOpenChange={setOdometerOpen}>
          <SheetContent
            className={dialogClassName}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              openingOdometer.current = false;
              triggerRef.current?.focus();
            }}
          >
            <SheetTitle>Record odometer</SheetTitle>
            <SheetDescription>
              Adds a manual reading with its own time. Existing readings are never overwritten.
            </SheetDescription>
            <RecordOdometerForm key={odometerSession} vehicleId={vehicleId} />
          </SheetContent>
        </Sheet>
      ) : null}
      {vehicleId !== null ? (
        <QuickTireSwitchDialog
          open={tireOpen}
          vehicleId={vehicleId}
          session={tireSession}
          onOpenChange={setTireOpen}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            openingOdometer.current = false;
            triggerRef.current?.focus();
          }}
        />
      ) : null}
      {vehicleId !== null ? (
        <QuickRefuelDialog
          open={refuelOpen}
          vehicleId={vehicleId}
          session={refuelSession}
          onOpenChange={setRefuelOpen}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            openingOdometer.current = false;
            triggerRef.current?.focus();
          }}
        />
      ) : null}
      {vehicleId !== null ? (
        <QuickRecordDialog
          kind={recordKind}
          vehicleId={vehicleId}
          session={recordSession}
          onOpenChange={(open) => {
            if (!open) setRecordKind(null);
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            openingOdometer.current = false;
            triggerRef.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}
