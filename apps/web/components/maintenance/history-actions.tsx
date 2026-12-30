"use client";

import type { RecordPrecision } from "@mboard/domain";
import { useRouter } from "next/navigation";

import { ConfirmDialog } from "@/components/maintenance/form-dialog";
import { deletedFilesText } from "@/lib/attachment-presentation";
import { sendJson, vehicleApiPath } from "@/lib/client/maintenance-forms";
import { formatEuroCentsWithPrecision } from "@/lib/maintenance-presentation";

/** An amount as History shows it, "≈" included (M12h). */
export type StoredAmount = { amountCents: number | null; amountPrecision: RecordPrecision };

function amountText({ amountCents, amountPrecision }: StoredAmount): string {
  return amountCents === null
    ? "unknown amount"
    : formatEuroCentsWithPrecision(amountCents, amountPrecision);
}

/** Query flags for a record delete; file deletion is confirmed only when files will be removed. */
export function deleteQuery(flags: Record<string, boolean>): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(flags)) if (value) params.set(name, "true");
  const query = params.toString();
  return query ? `?${query}` : "";
}

/** The server re-checks; a file attached meanwhile surfaces as a clear retry message. */
export function deleteFailureMessage(code: string, message: string): string {
  return code === "attachment_deletion_confirmation_required"
    ? "The attached files changed since this page loaded. Reload the page and confirm again."
    : message;
}

/**
 * Deleting an event removes its work items. Linked expenses are deleted with it only through
 * this explicit confirmation; resolved action items are unlinked, not deleted.
 */
export function DeleteEventButton({
  vehicleId,
  eventId,
  linkedExpenses,
  deletedFileCount,
  listHref
}: {
  vehicleId: string;
  eventId: string;
  linkedExpenses: StoredAmount[];
  /** Files attached only to this event or its linked expenses (deleted with it). */
  deletedFileCount: number;
  listHref: string;
}) {
  const router = useRouter();
  const count = linkedExpenses.length;
  const files = deletedFilesText(deletedFileCount);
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
              {linkedExpenses.map(amountText).join(", ")}) will be deleted too.
            </p>
          ) : null}
          {files ? <p className="font-medium text-foreground">{files}</p> : null}
          <p>Action items resolved by this event are kept and unlinked.</p>
        </>
      }
      confirmLabel={count > 0 ? "Delete event and expenses" : "Delete event"}
      onConfirm={async () => {
        const result = await sendJson(
          `${vehicleApiPath(vehicleId, "service-events", eventId)}${deleteQuery({
            confirmLinkedExpenseDeletion: count > 0,
            confirmAttachmentDeletion: deletedFileCount > 0
          })}`,
          "DELETE"
        );
        if (!result.ok)
          return { ok: false, message: deleteFailureMessage(result.code, result.message) };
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
  amount,
  deletedFileCount,
  afterHref
}: {
  vehicleId: string;
  expenseId: string;
  amount: StoredAmount;
  /** Files attached only to this expense (deleted with it). */
  deletedFileCount: number;
  afterHref: string | null;
}) {
  const router = useRouter();
  const files = deletedFilesText(deletedFileCount);
  return (
    <ConfirmDialog
      triggerLabel="Delete expense"
      triggerVariant="ghost"
      title="Delete this expense?"
      description={
        <>
          <p>
            {amount.amountCents === null
              ? "This payment (amount unknown) is removed from History."
              : `The payment of ${amountText(amount)} is removed from History.`}
          </p>
          {files ? <p className="font-medium text-foreground">{files}</p> : null}
        </>
      }
      confirmLabel="Delete expense"
      onConfirm={async () => {
        const result = await sendJson(
          `${vehicleApiPath(vehicleId, "expenses", expenseId)}${deleteQuery({
            confirmAttachmentDeletion: deletedFileCount > 0
          })}`,
          "DELETE"
        );
        if (!result.ok)
          return { ok: false, message: deleteFailureMessage(result.code, result.message) };
        if (afterHref) router.replace(afterHref);
        router.refresh();
        return { ok: true };
      }}
    />
  );
}
