"use client";

import { Plus, Wrench } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";

import { FormDialog } from "@/components/maintenance/form-dialog";
import {
  SavedNotice,
  addInvoiceFollowUp,
  type SavedFollowUp
} from "@/components/maintenance/saved-notice";
import {
  LogMaintenanceForm,
  type LogMaintenanceContext
} from "@/components/maintenance/log-maintenance-form";
import {
  ActionItemForm,
  ExpenseForm,
  ScheduleForm,
  type EventChoice,
  type ModificationOption,
  type TireSetOption
} from "@/components/maintenance/record-forms";
import { Button } from "@/components/ui/button";
import type {
  ActionItemDraft,
  ExpenseDraft,
  ScheduleDraft,
  ServiceEventDraft
} from "@/lib/client/maintenance-forms";

type ButtonVariant = "default" | "outline" | "subtle" | "ghost";

/** A button that opens a form dialog, refreshes the page on success and announces the result. */
export function Launcher({
  label,
  variant = "default",
  size,
  className,
  title,
  description,
  disabled,
  disabledReason,
  initiallyOpen = false,
  children
}: {
  label: ReactNode;
  variant?: ButtonVariant;
  size?: "sm" | "default";
  /** Extra classes for the trigger button, for example a full-width phone layout. */
  className?: string;
  title: string;
  description: string;
  /** A disabled trigger keeps its reason as the tooltip and accessible description. */
  disabled?: boolean;
  disabledReason?: string;
  /** Opens the dialog on the first render (for example from a deep link). */
  initiallyOpen?: boolean;
  /** `close` closes the dialog without saving (for an in-form Cancel button). */
  children: (
    onSaved: (message: string, followUp?: SavedFollowUp) => void,
    close: () => void
  ) => ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(initiallyOpen);
  const [session, setSession] = useState(0);
  const [message, setMessage] = useState("");
  const [followUp, setFollowUp] = useState<SavedFollowUp | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant={variant}
        {...(size ? { size } : {})}
        {...(className ? { className } : {})}
        {...(disabled ? { disabled: true, title: disabledReason } : {})}
        onClick={() => {
          setMessage("");
          setFollowUp(null);
          setSession((value) => value + 1);
          setOpen(true);
        }}
      >
        {label}
      </Button>
      {followUp ? (
        <SavedNotice
          message={message}
          followUp={followUp}
          onDismiss={() => {
            setFollowUp(null);
            setMessage("");
          }}
        />
      ) : (
        <span role="status" className="sr-only">
          {message}
        </span>
      )}
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={title}
        description={description}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
      >
        <div key={session}>
          {children(
            (saved, next) => {
              setMessage(saved);
              setFollowUp(next ?? null);
              setOpen(false);
              router.refresh();
            },
            () => setOpen(false)
          )}
        </div>
      </FormDialog>
    </>
  );
}

/**
 * The label of an "Add …" trigger. A page's own add button (default size, no draft) carries the
 * Plus icon (M12c follow-up, M12d); edit buttons and small in-record adds stay plain text.
 */
export function AddLabel({ label, pageLevel }: { label: string; pageLevel: boolean }) {
  if (!pageLevel) return label;
  return (
    <>
      <Plus className="size-4" aria-hidden="true" />
      {label}
    </>
  );
}

/** "Log maintenance" has the Maintenance navigation item's wrench (M12d). */
export function LogMaintenanceLauncher({
  context,
  label = "Log maintenance",
  variant,
  className
}: {
  context: LogMaintenanceContext;
  label?: string;
  variant?: ButtonVariant;
  className?: string;
}) {
  return (
    <Launcher
      label={
        <>
          <Wrench className="size-4" aria-hidden="true" />
          {label}
        </>
      }
      {...(variant ? { variant } : {})}
      {...(className ? { className } : {})}
      title="Log maintenance"
      description="Record completed work as one service event. Only performed work linked to a schedule resets it."
    >
      {(onSaved) => (
        <LogMaintenanceForm
          context={context}
          mode={{ kind: "create" }}
          onSaved={(message, createdEventId) =>
            onSaved(message, createdEventId ? addInvoiceFollowUp(createdEventId) : undefined)
          }
        />
      )}
    </Launcher>
  );
}

export function EditEventLauncher({
  context,
  eventId,
  initial,
  linkedExpenseCount,
  expensesOnSameDate
}: {
  context: LogMaintenanceContext;
  eventId: string;
  initial: ServiceEventDraft;
  linkedExpenseCount: number;
  /** Linked expenses with the event's own date: an edit of the date can move them too (M12h). */
  expensesOnSameDate: number;
}) {
  return (
    <Launcher
      label="Edit event"
      variant="outline"
      size="sm"
      title="Edit service event"
      description="Correct the event. Schedules recalculate automatically from the corrected record."
    >
      {(onSaved) => (
        <LogMaintenanceForm
          context={context}
          mode={{ kind: "edit", eventId, initial, linkedExpenseCount, expensesOnSameDate }}
          onSaved={(message) => onSaved(message)}
        />
      )}
    </Launcher>
  );
}

export function ExpenseLauncher({
  vehicleId,
  today,
  events,
  tireSets,
  modifications,
  initial,
  label = "Add expense",
  variant,
  size,
  className
}: {
  vehicleId: string;
  today: string;
  events: EventChoice[];
  tireSets?: TireSetOption[];
  modifications?: ModificationOption[];
  initial?: { id?: string; draft: ExpenseDraft };
  label?: string;
  variant?: ButtonVariant;
  size?: "sm" | "default";
  className?: string;
}) {
  return (
    <Launcher
      label={<AddLabel label={label} pageLevel={!initial && size !== "sm"} />}
      {...(variant ? { variant } : {})}
      {...(size ? { size } : {})}
      {...(className ? { className } : {})}
      title={initial?.id ? "Edit expense" : "Add expense"}
      description="One cost. Leave the amount empty if you don't know it."
    >
      {(onSaved) => (
        <ExpenseForm
          vehicleId={vehicleId}
          today={today}
          events={events}
          {...(tireSets ? { tireSets } : {})}
          {...(modifications ? { modifications } : {})}
          {...(initial ? { initial } : {})}
          onSaved={onSaved}
        />
      )}
    </Launcher>
  );
}

export function ActionItemLauncher({
  vehicleId,
  events,
  initial,
  label = "Add action item",
  variant,
  size
}: {
  vehicleId: string;
  events: EventChoice[];
  initial?: { id: string; draft: ActionItemDraft };
  label?: string;
  variant?: ButtonVariant;
  size?: "sm" | "default";
}) {
  return (
    <Launcher
      label={<AddLabel label={label} pageLevel={!initial && size !== "sm"} />}
      {...(variant ? { variant } : {})}
      {...(size ? { size } : {})}
      title={initial ? "Edit action item" : "Add action item"}
      description="An issue or task for this vehicle. Its estimated cost is never counted as an expense."
    >
      {(onSaved) => (
        <ActionItemForm
          vehicleId={vehicleId}
          events={events}
          {...(initial ? { initial } : {})}
          onSaved={onSaved}
        />
      )}
    </Launcher>
  );
}

export function ScheduleLauncher({
  vehicleId,
  today,
  customTypes,
  existing,
  label,
  variant,
  size,
  className
}: {
  vehicleId: string;
  today: string;
  customTypes: Array<{ id: string; name: string }>;
  existing?: { id: string; name: string; active: boolean; draft: ScheduleDraft };
  label: string;
  variant?: ButtonVariant;
  size?: "sm" | "default";
  className?: string;
}) {
  return (
    <Launcher
      label={<AddLabel label={label} pageLevel={!existing && size !== "sm"} />}
      {...(variant ? { variant } : {})}
      {...(size ? { size } : {})}
      {...(className ? { className } : {})}
      title={existing ? `Edit ${existing.name}` : "Add maintenance schedule"}
      description="Your own interval. MBoard ships no default intervals; whichever threshold comes first applies."
    >
      {(onSaved) => (
        <ScheduleForm
          vehicleId={vehicleId}
          today={today}
          customTypes={customTypes}
          {...(existing ? { existing } : {})}
          onSaved={onSaved}
        />
      )}
    </Launcher>
  );
}
