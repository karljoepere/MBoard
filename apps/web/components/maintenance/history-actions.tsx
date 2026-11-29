"use client";

import { useRouter } from "next/navigation";

import { ConfirmDialog } from "@/components/maintenance/form-dialog";
import { sendJson, vehicleApiPath } from "@/lib/client/maintenance-forms";
import { formatEuroCents } from "@/lib/maintenance-presentation";

/**
 * Deleting an event removes its work items. Linked expenses are deleted with it only through
 * this explicit confirmation; resolved action items are unlinked, not deleted.
 */
export function DeleteEventButton({
  vehicleId,
  eventId,
  linkedExpenseAmounts,
  listHref
}: {
  vehicleId: string;
  eventId: string;
  linkedExpenseAmounts: Array<number | null>;
  listHref: string;
}) {
  const router = useRouter();
  const count = linkedExpenseAmounts.length;
  return (
    <ConfirmDialog
      triggerLabel="Delete event"
      triggerVariant="ghost"
      title="Delete this service event?"
      description={
        <>
          <p>
            Its work items are deleted and any schedule it reset recalculates from older records.
          </p>
          {count > 0 ? (
            <p className="font-medium text-foreground">
              {count === 1 ? "Its linked expense" : `Its ${count} linked expenses`} (
              {linkedExpenseAmounts.map(formatEuroCents).join(", ")}) will be deleted too.
            </p>
          ) : null}
          <p>Action items resolved by this event are kept and unlinked.</p>
        </>
      }
      confirmLabel={count > 0 ? "Delete event and expenses" : "Delete event"}
      onConfirm={async () => {
        const result = await sendJson(
          `${vehicleApiPath(vehicleId, "service-events", eventId)}${
            count > 0 ? "?confirmLinkedExpenseDeletion=true" : ""
          }`,
          "DELETE"
        );
        if (!result.ok) return { ok: false, message: result.message };
        router.replace(listHref);
        router.refresh();
        return { ok: true };
      }}
    />
  );
}

export function DeleteExpenseButton({
  vehicleId,
  expenseId,
  amountCents,
  afterHref
}: {
  vehicleId: string;
  expenseId: string;
  amountCents: number | null;
  afterHref: string | null;
}) {
  const router = useRouter();
  return (
    <ConfirmDialog
      triggerLabel="Delete expense"
      triggerVariant="ghost"
      title="Delete this expense?"
      description={<p>The payment of {formatEuroCents(amountCents)} is removed from History.</p>}
      confirmLabel="Delete expense"
      onConfirm={async () => {
        const result = await sendJson(vehicleApiPath(vehicleId, "expenses", expenseId), "DELETE");
        if (!result.ok) return { ok: false, message: result.message };
        if (afterHref) router.replace(afterHref);
        router.refresh();
        return { ok: true };
      }}
    />
  );
}
