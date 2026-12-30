import type { CostOfOwnership } from "@mboard/domain";

import { Card } from "@/components/ui/card";
import {
  EXPENSES_COLOUR,
  PURCHASE_COLOUR,
  expenseCountLabel,
  formatApproximateEuro,
  formatEuroCents,
  ownershipShareLine,
  unknownAmountsLine
} from "@/lib/expense-presentation";
import { formatCalendarDate } from "@/lib/maintenance-presentation";

function Dot({ colour }: { colour: string }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block size-2 shrink-0 rounded-full"
      style={{ backgroundColor: colour }}
    />
  );
}

/**
 * One part of the breakdown: a row (label left, amount right) below 640 px and, from 640 px, a
 * left-aligned column only as wide as its content (at least 10 rem): label above the amount, then
 * the share line.
 */
function Part({
  label,
  colour,
  amount,
  detail,
  testId
}: {
  label: string;
  colour: string;
  amount: string;
  detail: string | null;
  testId: string;
}) {
  return (
    <div
      className="flex min-w-0 items-start justify-between gap-3 sm:block sm:min-w-40"
      data-testid={testId}
    >
      <p className="flex min-w-0 items-center gap-2 text-sm text-muted">
        <Dot colour={colour} />
        {label}
      </p>
      <div className="min-w-0 text-right sm:mt-1 sm:text-left">
        <p className="font-semibold tabular-nums text-foreground sm:text-lg">{amount}</p>
        {detail ? <p className="text-xs text-muted">{detail}</p> : null}
      </div>
    </div>
  );
}

/**
 * Cost of ownership (All time, with a purchase price): the total as the hero figure, a decorative
 * two-part bar of the split and the breakdown with its shares as text. The purchase price is
 * counted only here.
 */
export function CostOfOwnershipCard({
  ownership,
  acquiredOn
}: {
  ownership: CostOfOwnership;
  acquiredOn: string | null;
}) {
  const unknown = unknownAmountsLine(ownership.unknownCount);
  const acquired = acquiredOn === null ? null : formatCalendarDate(acquiredOn);
  return (
    <Card
      className="min-w-0 p-4 sm:p-5"
      aria-labelledby="ownership-heading"
      data-testid="cost-of-ownership"
    >
      <div className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
        <h2 id="ownership-heading" className="text-lg font-semibold">
          Cost of ownership
        </h2>
        {acquired ? (
          <p className="text-sm text-muted" data-testid="ownership-since">
            Since {acquired}
          </p>
        ) : null}
      </div>
      <p
        className="mt-3 break-words text-2xl font-bold tracking-tight tabular-nums text-foreground sm:text-3xl"
        data-testid="ownership-total"
      >
        {formatApproximateEuro(ownership.totalCents, ownership.approximate)}
      </p>
      <p className="mt-0.5 text-sm text-muted">Purchase price and everything recorded since</p>
      {unknown ? (
        <p className="mt-0.5 text-sm text-muted" data-testid="ownership-unknown">
          {unknown}
        </p>
      ) : null}
      {/* Decorative: the breakdown below carries the values. */}
      <div aria-hidden="true" className="mt-4 flex h-2 gap-0.5" data-testid="ownership-bar">
        {ownership.purchaseCents > 0 ? (
          <span
            className="block h-full min-w-1 rounded-full"
            style={{ flex: `${ownership.purchaseCents} 1 0`, backgroundColor: PURCHASE_COLOUR }}
          />
        ) : null}
        {ownership.expensesCents > 0 ? (
          <span
            className="block h-full min-w-1 rounded-full"
            style={{ flex: `${ownership.expensesCents} 1 0`, backgroundColor: EXPENSES_COLOUR }}
          />
        ) : null}
      </div>
      {/* Rows below 640 px; from 640 px two content-width columns with a thin divider between. */}
      <div className="mt-4 space-y-2 sm:flex sm:items-stretch sm:gap-x-8 sm:space-y-0">
        <Part
          label="Purchase price"
          colour={PURCHASE_COLOUR}
          amount={formatEuroCents(ownership.purchaseCents)}
          detail={ownershipShareLine(
            ownership.purchaseSharePercent,
            ownership.purchaseCents,
            acquired
          )}
          testId="ownership-purchase"
        />
        <span
          aria-hidden="true"
          className="hidden w-px shrink-0 self-stretch bg-border sm:block"
          data-testid="ownership-divider"
        />
        <Part
          label="Recorded expenses"
          colour={EXPENSES_COLOUR}
          amount={formatApproximateEuro(ownership.expensesCents, ownership.approximate)}
          detail={ownershipShareLine(
            ownership.expensesSharePercent,
            ownership.expensesCents,
            expenseCountLabel(ownership.expenseCount)
          )}
          testId="ownership-expenses"
        />
      </div>
    </Card>
  );
}
