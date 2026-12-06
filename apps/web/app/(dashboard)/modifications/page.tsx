import {
  MODIFICATION_FILTERS,
  parseModificationFilter,
  removedLabel,
  type ModificationFilter,
  type ModificationView
} from "@mboard/domain";
import { ChevronRight, Layers3 } from "lucide-react";
import Link from "next/link";

import { ModificationCategoryIcon } from "@/components/modifications/category-icon";
import { ModificationDetail } from "@/components/modifications/modification-detail";
import { ModificationLauncher } from "@/components/modifications/launchers";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { attachmentPanel } from "@/lib/attachment-context";
import {
  MODIFICATION_FILTER_LABELS,
  emptyFilterText,
  modificationCostCell,
  modificationRowDetail,
  modificationsHref
} from "@/lib/modification-presentation";
import { pageActionRowClassName } from "@/lib/page-actions";
import { requirePrincipal } from "@/lib/server/session";
import { attachmentService, modificationService, vehicleService } from "@/lib/server/services";
import { cn } from "@/lib/utils";

const DESCRIPTION =
  "Parts fitted to or removed from the car, with their details, files and the cost of their linked expenses.";

function FilterChips({
  filter,
  counts
}: {
  filter: ModificationFilter;
  counts: Record<ModificationFilter, number>;
}) {
  return (
    <nav aria-label="Status" className="mb-4" data-testid="modification-filters">
      <ul className="flex flex-wrap gap-2">
        {MODIFICATION_FILTERS.map((option) => {
          const active = option === filter;
          return (
            <li key={option}>
              <Link
                href={modificationsHref({ filter: option })}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-11 items-center rounded-xl border border-border px-3 text-sm font-medium tabular-nums hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active && "border-accent bg-accent/10 text-foreground"
                )}
              >
                {MODIFICATION_FILTER_LABELS[option]} ({counts[option]})
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function ModificationRow({
  view,
  acquiredOn,
  filter
}: {
  view: ModificationView;
  acquiredOn: string | null;
  filter: ModificationFilter;
}) {
  const { record } = view;
  const cost = modificationCostCell(view.cost);
  const removed = removedLabel(record);
  return (
    <li>
      <Link
        href={modificationsHref({ filter, mod: record.id })}
        className="flex min-h-14 items-center gap-3 px-3 py-3 hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4"
        data-testid="modification-row"
      >
        <ModificationCategoryIcon category={record.category} />
        <span className="min-w-0 flex-1">
          <span className="block break-words font-medium">{record.name}</span>
          <span className="block break-words text-xs text-muted">
            {modificationRowDetail(record, acquiredOn)}
          </span>
          {removed ? (
            <span className="block text-xs font-medium text-warning" data-testid="removed-label">
              {removed}
            </span>
          ) : null}
        </span>
        <span className="shrink-0 text-right text-sm" data-testid="modification-cost">
          {cost.amount ? <span className="block font-semibold">{cost.amount}</span> : null}
          <span className="block text-[11px] text-muted">{cost.note}</span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
      </Link>
    </li>
  );
}

export default async function ModificationsPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const principal = await requirePrincipal();
  const params = await searchParams;
  const vehicle = await vehicleService.selected(principal);
  if (!vehicle)
    return (
      <>
        <PageHeader title="Modifications" description={DESCRIPTION} icon={Layers3} />
        <Card>
          <CardContent className="p-5 text-sm text-muted">
            Add or select a vehicle in{" "}
            <Link className="text-accent underline" href="/settings">
              Settings
            </Link>{" "}
            to record its modifications.
          </CardContent>
        </Card>
      </>
    );

  const [view, files] = await Promise.all([
    modificationService.view(principal, vehicle.id),
    attachmentService.vehicleAttachments(principal, vehicle.id)
  ]);
  if (!view || !files) return null;
  const filter = parseModificationFilter(params.status);
  const selectedId = typeof params.mod === "string" ? params.mod : null;
  const selected = selectedId
    ? view.modifications.find((entry) => entry.record.id === selectedId)
    : undefined;

  if (selected)
    return (
      <>
        <PageHeader title="Modifications" description={DESCRIPTION} icon={Layers3} />
        <ModificationDetail
          view={selected}
          vehicleId={vehicle.id}
          today={view.today}
          acquiredOn={view.vehicle.acquiredOn}
          files={attachmentPanel(files, { kind: "modification", id: selected.record.id })}
          backHref={modificationsHref({ filter })}
        />
      </>
    );

  // The service orders All as installed (newest first) then removed; a chip keeps that order.
  const rows = view.modifications.filter(
    (entry) => filter === "all" || entry.record.status === filter
  );
  const empty = view.counts.all === 0;
  return (
    <>
      <PageHeader title="Modifications" description={DESCRIPTION} icon={Layers3} />
      <div data-testid="page-actions" className={pageActionRowClassName}>
        <ModificationLauncher
          vehicleId={vehicle.id}
          today={view.today}
          label="Add modification"
          className="col-span-2 w-full px-3 lg:w-auto lg:px-4"
          initiallyOpen={params.add === "modification"}
        />
      </div>
      {empty ? (
        <Card data-testid="modifications-empty">
          <CardContent className="space-y-3 p-5 text-sm">
            <p className="font-medium">No modifications yet.</p>
            <p className="text-muted">
              Record parts fitted to the car, including those that came with it. Link their expenses
              from the expense form to see what each one cost.
            </p>
            <ModificationLauncher
              vehicleId={vehicle.id}
              today={view.today}
              label="Add modification"
              variant="outline"
              size="sm"
            />
          </CardContent>
        </Card>
      ) : (
        <>
          <FilterChips filter={filter} counts={view.counts} />
          <Card className="overflow-hidden" data-testid="modifications-card">
            {rows.length === 0 ? (
              <p className="p-5 text-sm text-muted" data-testid="modifications-filter-empty">
                {emptyFilterText(filter)}
              </p>
            ) : (
              <ul
                className="divide-y divide-border/60"
                aria-label="Modifications"
                data-testid="modifications-list"
              >
                {rows.map((entry) => (
                  <ModificationRow
                    key={entry.record.id}
                    view={entry}
                    acquiredOn={view.vehicle.acquiredOn}
                    filter={filter}
                  />
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </>
  );
}
