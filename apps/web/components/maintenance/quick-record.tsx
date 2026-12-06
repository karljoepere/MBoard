"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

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
  type EventChoice,
  type ModificationOption,
  type TireSetOption
} from "@/components/maintenance/record-forms";
import { vehicleApiPath } from "@/lib/client/maintenance-forms";
import {
  eventChoices,
  logContextFromView,
  type MaintenanceViewLike
} from "@/lib/maintenance-context";

export type QuickRecordKind = "maintenance" | "expense" | "action";

type LoadState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      context: LogMaintenanceContext;
      events: EventChoice[];
      /** Expenses can link only to owner-period events (M5c). */
      expenseEvents: EventChoice[];
      /** M6: the vehicle's tire sets for the expense "Tire set" choice. */
      tireSets: TireSetOption[];
      /** M9: the vehicle's modifications for the expense "Modification" choice. */
      modifications: ModificationOption[];
    };

/** Loads the selected vehicle's active schedules, latest odometer and events for a quick form. */
function useRecordContext(vehicleId: string): LoadState {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [viewResponse, eventsResponse, tireSetsResponse, modificationsResponse] =
          await Promise.all([
            fetch(vehicleApiPath(vehicleId, "maintenance-schedules")),
            fetch(vehicleApiPath(vehicleId, "service-events")),
            fetch(vehicleApiPath(vehicleId, "tire-sets")),
            fetch(vehicleApiPath(vehicleId, "modifications"))
          ]);
        if (
          !viewResponse.ok ||
          !eventsResponse.ok ||
          !tireSetsResponse.ok ||
          !modificationsResponse.ok
        )
          throw new Error("load failed");
        const tireSets = ((await tireSetsResponse.json()) as { data: TireSetOption[] }).data;
        const modifications = (
          (await modificationsResponse.json()) as { data: ModificationOption[] }
        ).data;
        const view = ((await viewResponse.json()) as { data: MaintenanceViewLike }).data;
        const events = (
          (await eventsResponse.json()) as {
            data: Array<{
              id: string;
              ownershipScope: "owner" | "previous_owner";
              occurredOn: string;
              occurredOnLatest: string | null;
              workItems: Array<{ description: string }>;
            }>;
          }
        ).data;
        if (!cancelled)
          setState({
            kind: "ready",
            context: logContextFromView(view),
            events: eventChoices(events),
            expenseEvents: eventChoices(events.filter((event) => event.ownershipScope === "owner")),
            tireSets,
            modifications
          });
      } catch {
        if (!cancelled)
          setState({
            kind: "error",
            message: "The vehicle's schedules could not be loaded. Close and try again."
          });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [vehicleId]);
  return state;
}

const TITLES: Record<QuickRecordKind, { title: string; description: string }> = {
  maintenance: {
    title: "Log maintenance",
    description:
      "Record completed work as one service event. Only performed work linked to a schedule resets it."
  },
  expense: {
    title: "Add expense",
    description:
      "One payment. Leave the amount empty if it is unknown; estimates are never expenses."
  },
  action: {
    title: "Add action item",
    description:
      "An issue or task for this vehicle. Its estimated cost is never counted as an expense."
  }
};

function QuickRecordBody({
  kind,
  vehicleId,
  onSaved
}: {
  kind: QuickRecordKind;
  vehicleId: string;
  onSaved: (message: string, followUp?: SavedFollowUp) => void;
}) {
  const state = useRecordContext(vehicleId);
  if (state.kind === "loading")
    return (
      <p className="mt-5 text-sm text-muted" role="status">
        Loading the vehicle&apos;s schedules…
      </p>
    );
  if (state.kind === "error")
    return (
      <p className="mt-5 text-sm text-danger" role="alert">
        {state.message}
      </p>
    );
  if (kind === "maintenance")
    return (
      <LogMaintenanceForm
        context={state.context}
        mode={{ kind: "create" }}
        onSaved={(message, createdEventId) =>
          onSaved(message, createdEventId ? addInvoiceFollowUp(createdEventId) : undefined)
        }
      />
    );
  if (kind === "expense")
    return (
      <ExpenseForm
        vehicleId={vehicleId}
        today={state.context.today}
        events={state.expenseEvents}
        tireSets={state.tireSets}
        modifications={state.modifications}
        onSaved={onSaved}
      />
    );
  return <ActionItemForm vehicleId={vehicleId} events={state.events} onSaved={onSaved} />;
}

export function QuickRecordDialog({
  kind,
  vehicleId,
  session,
  onOpenChange,
  onCloseAutoFocus
}: {
  kind: QuickRecordKind | null;
  vehicleId: string;
  session: number;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const router = useRouter();
  const [announcement, setAnnouncement] = useState("");
  const [followUp, setFollowUp] = useState<SavedFollowUp | null>(null);
  const copy = TITLES[kind ?? "maintenance"];
  return (
    <>
      {followUp ? (
        <SavedNotice
          message={announcement}
          followUp={followUp}
          onDismiss={() => {
            setFollowUp(null);
            setAnnouncement("");
          }}
        />
      ) : (
        <span role="status" className="sr-only">
          {announcement}
        </span>
      )}
      <FormDialog
        open={kind !== null}
        onOpenChange={onOpenChange}
        title={copy.title}
        description={copy.description}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {kind ? (
          <QuickRecordBody
            key={`${kind}-${session}`}
            kind={kind}
            vehicleId={vehicleId}
            onSaved={(message, next) => {
              setAnnouncement(message);
              setFollowUp(next ?? null);
              onOpenChange(false);
              router.refresh();
            }}
          />
        ) : null}
      </FormDialog>
    </>
  );
}
