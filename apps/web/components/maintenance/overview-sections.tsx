import type { HistoryEntry, OverviewMaintenanceSummary, ScheduleStatusView } from "@mboard/domain";
import { expenseCategoryLabel } from "@mboard/domain";
import { ClipboardList, History, Wrench } from "lucide-react";
import Link from "next/link";

import { DueStatusBadge } from "@/components/maintenance/schedule-status";
import { Card } from "@/components/ui/card";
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
      <p className="mt-0.5 break-words text-xs text-muted">
        {dueDetailLines(view.evaluation).join(" · ")}
      </p>
    </li>
  );
}

function historyLabel(entry: HistoryEntry): string {
  if (entry.kind === "event") {
    const [first, ...rest] = entry.event.workItems;
    return `${first?.description ?? "Service event"}${rest.length ? ` +${rest.length}` : ""}`;
  }
  return `${entry.expense.description ?? expenseCategoryLabel(entry.expense.category)} · ${formatEuroCents(entry.expense.amountCents)}`;
}

const PRIORITY = { high: "High", medium: "Medium", low: "Low" } as const;

/** Overview sections backed by canonical records; nothing renders as an empty placeholder. */
export function OverviewMaintenanceSections({ summary }: { summary: OverviewMaintenanceSummary }) {
  const { maintenance, openActionItems, recentHistory } = summary;
  return (
    <div className="mt-4 grid gap-3 lg:grid-cols-3">
      {maintenance.kind === "setup" ? (
        <Card data-testid="overview-maintenance" className="p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Wrench className="size-4 text-accent" aria-hidden="true" />
            Maintenance
          </h2>
          <Link className={linkClass} href="/maintenance">
            Set up maintenance schedules
          </Link>
        </Card>
      ) : maintenance.kind === "schedules" ? (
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
      ) : null}
      {openActionItems.length > 0 ? (
        <Card data-testid="overview-action-items" className="min-w-0 p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <ClipboardList className="size-4 text-accent" aria-hidden="true" />
            Open action items
          </h2>
          <ul className="mt-2 space-y-2 text-sm">
            {openActionItems.map((item) => (
              <li key={item.id} className="min-w-0">
                <span className="block break-words font-medium">{item.title}</span>
                <span className="block text-xs text-muted">
                  {item.kind === "issue" ? "Issue" : "Task"} · {PRIORITY[item.priority]} priority
                  {item.deadlineOn ? ` · deadline ${formatCalendarDate(item.deadlineOn)}` : ""}
                </span>
              </li>
            ))}
          </ul>
          <Link className={linkClass} href="/maintenance#action-items">
            All action items
          </Link>
        </Card>
      ) : null}
      {recentHistory.length > 0 ? (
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
                </Link>
              </li>
            ))}
          </ul>
          <Link className={linkClass} href="/history">
            View history
          </Link>
        </Card>
      ) : null}
    </div>
  );
}
