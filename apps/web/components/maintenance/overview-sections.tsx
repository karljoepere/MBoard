import type { HistoryEntry, OverviewMaintenanceSummary, ScheduleStatusView } from "@mboard/domain";
import { expenseCategoryLabel } from "@mboard/domain";
import { ClipboardList, History, Wrench } from "lucide-react";
import Link from "next/link";

import { PriorityBadge } from "@/components/maintenance/priority-badge";
import { DueStatusBadge } from "@/components/maintenance/schedule-status";
import { Card } from "@/components/ui/card";
import { ACTION_ITEM_KIND_LABEL } from "@/lib/action-item-presentation";
import {
  dueDetailLines,
  formatCalendarDate,
  formatEuroCents
} from "@/lib/maintenance-presentation";

const linkClass =
  "inline-flex min-h-11 items-center text-sm font-semibold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function ScheduleLine({ view, emphasis }: { view: ScheduleStatusView; emphasis?: boolean }) {
  return (
    <li className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className={emphasis ? "font-semibold" : "font-medium"}>{view.name}</span>
        <DueStatusBadge status={view.evaluation.status} partial={view.evaluation.partial} />
      </div>
      {/* M6: one line per dimension, brackets instead of " · " separators. */}
      <p className="mt-0.5 break-words text-xs text-muted">
        {dueDetailLines(view.evaluation, "brackets").map((line) => (
          <span key={line} className="block">
            {line}
          </span>
        ))}
      </p>
    </li>
  );
}

function historyLabel(entry: HistoryEntry): string {
  if (entry.kind === "event") {
    const [first, ...rest] = entry.event.workItems;
    return `${first?.description ?? "Service event"}${rest.length ? ` +${rest.length}` : ""}`;
  }
  return entry.expense.description ?? expenseCategoryLabel(entry.expense.category);
}

/*
 * Overview cards backed by canonical records. Each renders nothing when it has no content, so the
 * Overview secondary grid never shows an empty placeholder.
 */

export function OverviewMaintenanceCard({ summary }: { summary: OverviewMaintenanceSummary }) {
  const { maintenance } = summary;
  if (maintenance.kind === "setup")
    return (
      <Card data-testid="overview-maintenance" className="min-w-0 p-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Wrench className="size-4 text-accent" aria-hidden="true" />
          Maintenance
        </h2>
        <Link className={linkClass} href="/maintenance">
          Set up maintenance schedules
        </Link>
      </Card>
    );
  if (maintenance.kind !== "schedules") return null;
  return (
    <Card data-testid="overview-maintenance" className="min-w-0 p-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <Wrench className="size-4 text-accent" aria-hidden="true" />
        Next service
      </h2>
      <ul className="mt-2 space-y-3 text-sm">
        <ScheduleLine view={maintenance.next} emphasis />
        {maintenance.attention.map((view) => (
          <ScheduleLine key={view.schedule.id} view={view} />
        ))}
      </ul>
      <Link className={linkClass} href="/maintenance">
        View maintenance
      </Link>
    </Card>
  );
}

export function OverviewActionItemsCard({ summary }: { summary: OverviewMaintenanceSummary }) {
  const { openActionItems } = summary;
  if (openActionItems.length === 0) return null;
  return (
    <Card data-testid="overview-action-items" className="min-w-0 p-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <ClipboardList className="size-4 text-accent" aria-hidden="true" />
        Open action items
      </h2>
      <ul className="mt-2 space-y-2 text-sm">
        {openActionItems.map((item) => (
          <li key={item.id} data-testid="overview-action-item" className="flex min-w-0 gap-2">
            <span className="min-w-0 flex-1">
              <span className="block break-words font-medium">{item.title}</span>
              <span className="block text-xs text-muted">{ACTION_ITEM_KIND_LABEL[item.kind]}</span>
              {item.status === "in_progress" ? (
                <span className="block text-xs text-muted">In progress</span>
              ) : null}
              {item.deadlineOn ? (
                <span className="block text-xs text-muted">
                  Deadline {formatCalendarDate(item.deadlineOn)}
                </span>
              ) : null}
            </span>
            <PriorityBadge priority={item.priority} className="self-start" />
          </li>
        ))}
      </ul>
      <Link className={linkClass} href="/maintenance#action-items">
        All action items
      </Link>
    </Card>
  );
}

export function OverviewHistoryCard({ summary }: { summary: OverviewMaintenanceSummary }) {
  const { recentHistory } = summary;
  if (recentHistory.length === 0) return null;
  return (
    <Card data-testid="overview-history" className="min-w-0 p-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <History className="size-4 text-accent" aria-hidden="true" />
        Recent history
      </h2>
      <ul className="mt-2 space-y-1 text-sm">
        {recentHistory.map((entry) => (
          <li key={entry.key} className="min-w-0">
            <Link
              className="block min-h-11 py-1 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              href={`/history?entry=${encodeURIComponent(entry.key)}`}
            >
              <span className="block text-xs text-muted">
                {formatCalendarDate(entry.occurredOn)}
              </span>
              <span className="block break-words">{historyLabel(entry)}</span>
              {entry.kind === "expense" ? (
                <span className="block text-xs text-muted">
                  {formatEuroCents(entry.expense.amountCents)}
                </span>
              ) : null}
            </Link>
          </li>
        ))}
      </ul>
      <Link className={linkClass} href="/history">
        View history
      </Link>
    </Card>
  );
}
