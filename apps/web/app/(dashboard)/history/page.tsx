import {
  EXPENSE_CATEGORIES,
  coverageLabel,
  expenseCategoryLabel,
  sourceLine,
  type ExpenseRecord,
  type HistoryEntry,
  type HistoryFilter,
  type ServiceEventRecord,
  type VehicleAttachments
} from "@mboard/domain";
import { ArrowLeft, History } from "lucide-react";
import Link from "next/link";

import { AttachmentsSection } from "@/components/attachments/attachments-section";
import { fieldClassName } from "@/components/auth-shell";
import { DeleteEventButton, DeleteExpenseButton } from "@/components/maintenance/history-actions";
import { HistoryFilters } from "@/components/maintenance/history-filters";
import { PreviousOwnersSection } from "@/components/maintenance/previous-owners-section";
import {
  EditEventLauncher,
  ExpenseLauncher,
  LogMaintenanceLauncher
} from "@/components/maintenance/launchers";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { attachmentPanel, filesDeletedWith } from "@/lib/attachment-context";
import {
  eventChoices,
  eventDraft,
  expenseDraft,
  logContextFromView
} from "@/lib/maintenance-context";
import {
  activeHistoryFilterCount,
  formatDateRange,
  formatEuroCentsWithPrecision,
  formatKmWithPrecision,
  previousOwnersHeading,
  recordedCostsLine
} from "@/lib/maintenance-presentation";
import { pageActionButtonClassName, pageActionRowClassName } from "@/lib/page-actions";
import { parseHistoryFilter } from "@/lib/server/maintenance-validation";
import { requirePrincipal } from "@/lib/server/session";
import { attachmentService, maintenanceService, vehicleService } from "@/lib/server/services";
import { cn } from "@/lib/utils";

function filterQuery(filter: HistoryFilter, entry?: string): string {
  const params = new URLSearchParams();
  if (filter.type !== "all") params.set("type", filter.type);
  if (filter.category) params.set("category", filter.category);
  if (filter.from) params.set("from", filter.from);
  if (filter.to) params.set("to", filter.to);
  if (entry) params.set("entry", entry);
  const query = params.toString();
  return query ? `/history?${query}` : "/history";
}

function eventSummary(event: ServiceEventRecord): string {
  const [first, ...rest] = event.workItems;
  return `${first?.description ?? "Service event"}${rest.length ? ` +${rest.length} more` : ""}`;
}

function entryTitle(entry: HistoryEntry): string {
  if (entry.kind === "event") return eventSummary(entry.event);
  return entry.expense.description ?? expenseCategoryLabel(entry.expense.category);
}

function expenseAmount(expense: ExpenseRecord): string {
  return formatEuroCentsWithPrecision(expense.amountCents, expense.amountPrecision);
}

function eventKm(event: ServiceEventRecord): string | null {
  return event.odometerKm === null
    ? null
    : formatKmWithPrecision(event.odometerKm, event.odometerPrecision);
}

function entryMeta(entry: HistoryEntry): string {
  if (entry.kind === "event") {
    const costs = entry.event.expenses;
    const covered = coverageLabel(entry.event.coverage);
    return [
      "Service event",
      eventKm(entry.event),
      covered,
      costs.length ? costs.map(expenseAmount).join(" + ") : covered ? null : "No cost recorded"
    ]
      .filter(Boolean)
      .join(" · ");
  }
  return `Expense · ${expenseCategoryLabel(entry.expense.category)} · ${expenseAmount(entry.expense)}`;
}

function entryDate(entry: HistoryEntry): string {
  return entry.kind === "event"
    ? formatDateRange(entry.event.occurredOn, entry.event.occurredOnLatest)
    : formatDateRange(entry.expense.occurredOn, entry.expense.occurredOnLatest);
}

/** A linked expense repeats its source only when it differs from its event's. */
function expenseSourceDiffers(expense: ExpenseRecord, event: ServiceEventRecord): boolean {
  return expense.source !== event.source || expense.sourceReference !== event.sourceReference;
}

function EventDetail({
  event,
  scheduleNames,
  vehicleId,
  today,
  context,
  choices,
  listHref,
  files
}: {
  event: ServiceEventRecord;
  scheduleNames: Map<string, string>;
  vehicleId: string;
  today: string;
  context: ReturnType<typeof logContextFromView>;
  choices: ReturnType<typeof eventChoices>;
  listHref: string;
  files: VehicleAttachments;
}) {
  const previousOwner = event.ownershipScope === "previous_owner";
  const covered = coverageLabel(event.coverage);
  return (
    <article aria-labelledby="history-detail-heading" data-testid="history-detail">
      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">
        {previousOwner ? "Service event · previous owner" : "Service event"}
      </p>
      <h2 id="history-detail-heading" className="mt-1 text-xl font-semibold">
        {formatDateRange(event.occurredOn, event.occurredOnLatest)}
      </h2>
      {covered ? (
        <p data-testid="event-coverage" className="mt-1 text-sm">
          {covered}
        </p>
      ) : null}
      <section className="mt-4">
        <h3 className="text-sm font-semibold">Details</h3>
        <dl className="mt-2 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[9rem_1fr]">
          <dt className="text-muted">Odometer</dt>
          <dd>{event.odometerKm === null ? "Not recorded" : `${eventKm(event)} (event only)`}</dd>
          <dt className="text-muted">Workshop</dt>
          <dd className="break-words">{event.performer ?? "Not recorded"}</dd>
          {event.notes ? (
            <>
              <dt className="text-muted">Notes</dt>
              <dd className="whitespace-pre-line break-words">{event.notes}</dd>
            </>
          ) : null}
        </dl>
      </section>
      <section className="mt-4">
        <h3 className="text-sm font-semibold">Work items</h3>
        <ul className="mt-2 space-y-1 text-sm">
          {event.workItems.map((item) => (
            <li key={item.id} className="break-words">
              {item.description}
              <span className="text-muted">
                {" · "}
                {item.scheduleId
                  ? `${scheduleNames.get(item.scheduleId) ?? "Schedule"}${item.performed ? " · resets schedule" : ""}`
                  : "Not linked"}
                {item.performed ? "" : " · not performed"}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="mt-4">
        <h3 className="text-sm font-semibold">Costs</h3>
        {previousOwner ? (
          <p className="mt-2 text-sm text-muted">
            Work done by a previous owner carries no costs in MBoard.
          </p>
        ) : event.expenses.length === 0 ? (
          <p className="mt-2 text-sm text-muted">
            {covered ? `${covered}; no cost recorded.` : "No cost recorded for this event."}
          </p>
        ) : (
          <ul className="mt-2 space-y-2 text-sm">
            {event.expenses.map((expense) => (
              <li key={expense.id} className="rounded-xl border border-border p-3">
                <p className="font-medium">
                  {expenseAmount(expense)} · {expenseCategoryLabel(expense.category)}
                </p>
                <p className="text-xs text-muted">
                  Paid {formatDateRange(expense.occurredOn, expense.occurredOnLatest)}
                  {expense.description ? ` · ${expense.description}` : ""}
                </p>
                {expenseSourceDiffers(expense, event) ? (
                  <p className="text-xs text-muted">
                    {sourceLine(expense.source, expense.sourceReference)}
                  </p>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-2">
                  <ExpenseLauncher
                    vehicleId={vehicleId}
                    today={today}
                    events={choices}
                    initial={{ id: expense.id, draft: expenseDraft(expense) }}
                    label="Edit expense"
                    variant="outline"
                    size="sm"
                  />
                  <DeleteExpenseButton
                    vehicleId={vehicleId}
                    expenseId={expense.id}
                    amountCents={expense.amountCents}
                    deletedFileCount={filesDeletedWith(files, [
                      { kind: "expense", id: expense.id }
                    ])}
                    afterHref={null}
                  />
                </div>
                <AttachmentsSection
                  vehicleId={vehicleId}
                  data={attachmentPanel(files, { kind: "expense", id: expense.id })}
                  recordLabel="this expense"
                  collapsible
                  id={`attachments-expense-${expense.id}`}
                />
              </li>
            ))}
          </ul>
        )}
        {previousOwner ? null : (
          <div className="mt-2">
            <ExpenseLauncher
              vehicleId={vehicleId}
              today={today}
              events={choices}
              initial={{
                draft: {
                  occurredOn: event.occurredOn,
                  dateApproximate: event.occurredOnLatest !== null,
                  occurredOnLatest: event.occurredOnLatest ?? "",
                  category: "maintenance",
                  amount: "",
                  amountApproximate: false,
                  description: "",
                  eventId: event.id
                }
              }}
              label="Add expense to this event"
              variant="ghost"
              size="sm"
            />
          </div>
        )}
      </section>
      <AttachmentsSection
        vehicleId={vehicleId}
        data={attachmentPanel(files, { kind: "service_event", id: event.id })}
        recordLabel="this service event"
        id="attachments"
      />
      <p data-testid="record-source" className="mt-4 text-xs text-muted">
        {sourceLine(event.source, event.sourceReference)}
      </p>
      <div className="mt-5 flex flex-wrap gap-2 border-t border-border pt-4">
        <EditEventLauncher
          context={context}
          eventId={event.id}
          initial={eventDraft(event)}
          linkedExpenseCount={event.expenses.length}
        />
        <DeleteEventButton
          vehicleId={vehicleId}
          eventId={event.id}
          linkedExpenseAmounts={event.expenses.map((expense) => expense.amountCents)}
          deletedFileCount={filesDeletedWith(files, [
            { kind: "service_event", id: event.id },
            ...event.expenses.map((expense) => ({ kind: "expense" as const, id: expense.id }))
          ])}
          listHref={listHref}
        />
      </div>
    </article>
  );
}

export default async function HistoryPage({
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
        <PageHeader
          title="History"
          description="Service events and recorded expenses."
          icon={History}
        />
        <Card>
          <CardContent className="p-5 text-sm text-muted">
            Add or select a vehicle in{" "}
            <Link className="text-accent underline" href="/settings">
              Settings
            </Link>{" "}
            to see its history.
          </CardContent>
        </Card>
      </>
    );

  const filter = parseHistoryFilter(params);
  const [history, view, allEvents, files] = await Promise.all([
    maintenanceService.history(principal, vehicle.id, filter),
    maintenanceService.view(principal, vehicle.id),
    maintenanceService.events(principal, vehicle.id),
    attachmentService.vehicleAttachments(principal, vehicle.id)
  ]);
  if (!history || !view || !files) return null;
  const selectedKey = typeof params.entry === "string" ? params.entry : null;
  const previousOwnerEntries: HistoryEntry[] = history.previousOwnerEvents.map((event) => ({
    kind: "event",
    key: `event:${event.id}`,
    occurredOn: event.occurredOn,
    event
  }));
  const selected =
    [...history.entries, ...previousOwnerEntries].find((entry) => entry.key === selectedKey) ??
    null;
  const previousOwnerSelected = previousOwnerEntries.some((entry) => entry.key === selected?.key);
  const context = logContextFromView(view);
  const choices = eventChoices(allEvents.filter((event) => event.ownershipScope === "owner"));
  const scheduleNames = new Map(context.schedules.map((schedule) => [schedule.id, schedule.name]));
  const listHref = filterQuery(filter);
  const filtered = activeHistoryFilterCount(filter) > 0;

  return (
    <>
      <PageHeader
        title="History"
        description="Service events and recorded expenses for this vehicle, newest first."
        icon={History}
      />
      <div data-testid="page-actions" className={pageActionRowClassName}>
        <LogMaintenanceLauncher context={context} className={pageActionButtonClassName} />
        <ExpenseLauncher
          vehicleId={vehicle.id}
          today={view.today}
          events={choices}
          variant="outline"
          className={pageActionButtonClassName}
        />
      </div>

      <HistoryFilters activeCount={activeHistoryFilterCount(filter)} hidden={selected !== null}>
        <label className="block text-sm font-medium">
          Type
          <select name="type" className={fieldClassName} defaultValue={filter.type}>
            <option value="all">Events and expenses</option>
            <option value="events">Service events</option>
            <option value="expenses">Standalone expenses</option>
          </select>
        </label>
        <label className="block text-sm font-medium">
          Category
          <select name="category" className={fieldClassName} defaultValue={filter.category ?? ""}>
            <option value="">All categories</option>
            {EXPENSE_CATEGORIES.map((category) => (
              <option key={category.key} value={category.key}>
                {category.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-medium">
          From
          <input
            type="date"
            name="from"
            className={fieldClassName}
            defaultValue={filter.from ?? ""}
          />
        </label>
        <label className="block text-sm font-medium">
          To
          <input type="date" name="to" className={fieldClassName} defaultValue={filter.to ?? ""} />
        </label>
        <div className="flex items-end gap-2">
          <button
            type="submit"
            className="inline-flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Apply
          </button>
          {filtered ? (
            <Link
              href="/history"
              className="inline-flex min-h-11 items-center rounded-xl border border-border px-4 text-sm font-semibold text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Reset
            </Link>
          ) : null}
        </div>
      </HistoryFilters>

      <p data-testid="history-costs" className={cn("mb-4 text-sm", selected && "max-lg:hidden")}>
        {recordedCostsLine(history.costs)}
        <span className="text-muted">
          {" · "}
          {filtered ? "for the current filter" : "all dates and categories"}
        </span>
      </p>

      {history.entries.length === 0 && previousOwnerEntries.length === 0 ? (
        <Card data-testid="history-empty">
          <CardContent className="p-5 text-sm text-muted">
            {filtered
              ? "No entries match these filters."
              : "No service events or expenses are recorded yet. Log maintenance or add an expense to start the history."}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
          <div className={cn("min-w-0 space-y-4", selected && "max-lg:hidden")}>
            {history.entries.length === 0 ? (
              <Card data-testid="history-empty">
                <CardContent className="p-5 text-sm text-muted">
                  {filtered
                    ? "No entries match these filters."
                    : "No service events or expenses of your own are recorded yet. Log maintenance or add an expense to start your history."}
                </CardContent>
              </Card>
            ) : (
              <ol aria-label="History timeline" className="min-w-0 space-y-2">
                {history.entries.map((entry) => {
                  const active = entry.key === selected?.key;
                  return (
                    <li key={entry.key}>
                      <Link
                        href={filterQuery(filter, entry.key)}
                        aria-current={active ? "true" : undefined}
                        data-testid="history-entry"
                        className={cn(
                          "block min-w-0 rounded-2xl border border-border bg-surface/80 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          active && "border-accent"
                        )}
                      >
                        <span className="block text-xs text-muted">{entryDate(entry)}</span>
                        <span className="block break-words font-medium">{entryTitle(entry)}</span>
                        <span className="block break-words text-xs text-muted">
                          {entryMeta(entry)}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ol>
            )}
            {previousOwnerEntries.length > 0 ? (
              <PreviousOwnersSection
                heading={previousOwnersHeading(previousOwnerEntries.length)}
                defaultOpen={previousOwnerSelected}
                rows={history.previousOwnerEvents.map((event) => ({
                  key: event.id,
                  href: filterQuery(filter, `event:${event.id}`),
                  date: formatDateRange(event.occurredOn, event.occurredOnLatest),
                  km: eventKm(event),
                  performer: event.performer,
                  summary: eventSummary(event),
                  coverage: coverageLabel(event.coverage),
                  active: selected?.key === `event:${event.id}`
                }))}
              />
            ) : null}
          </div>
          <Card className={cn("min-w-0 p-4 sm:p-5", !selected && "max-lg:hidden")}>
            {selected ? (
              <>
                <Link
                  href={listHref}
                  className="mb-3 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-accent lg:hidden"
                >
                  <ArrowLeft className="size-4" aria-hidden="true" />
                  Back to history
                </Link>
                {selected.kind === "event" ? (
                  <EventDetail
                    event={selected.event}
                    scheduleNames={scheduleNames}
                    vehicleId={vehicle.id}
                    today={view.today}
                    context={context}
                    choices={choices}
                    listHref={listHref}
                    files={files}
                  />
                ) : (
                  <article aria-labelledby="history-detail-heading" data-testid="history-detail">
                    <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">
                      Expense
                    </p>
                    <h2 id="history-detail-heading" className="mt-1 text-xl font-semibold">
                      {expenseAmount(selected.expense)}
                    </h2>
                    <dl className="mt-4 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[9rem_1fr]">
                      <dt className="text-muted">Date</dt>
                      <dd>
                        {formatDateRange(
                          selected.expense.occurredOn,
                          selected.expense.occurredOnLatest
                        )}
                      </dd>
                      <dt className="text-muted">Category</dt>
                      <dd>{expenseCategoryLabel(selected.expense.category)}</dd>
                      <dt className="text-muted">Description</dt>
                      <dd className="break-words">
                        {selected.expense.description ?? "Not recorded"}
                      </dd>
                    </dl>
                    <AttachmentsSection
                      vehicleId={vehicle.id}
                      data={attachmentPanel(files, { kind: "expense", id: selected.expense.id })}
                      recordLabel="this expense"
                      id="attachments"
                    />
                    <p data-testid="record-source" className="mt-4 text-xs text-muted">
                      {sourceLine(selected.expense.source, selected.expense.sourceReference)}
                    </p>
                    <div className="mt-5 flex flex-wrap gap-2 border-t border-border pt-4">
                      <ExpenseLauncher
                        vehicleId={vehicle.id}
                        today={view.today}
                        events={choices}
                        initial={{ id: selected.expense.id, draft: expenseDraft(selected.expense) }}
                        label="Edit expense"
                        variant="outline"
                        size="sm"
                      />
                      <DeleteExpenseButton
                        vehicleId={vehicle.id}
                        expenseId={selected.expense.id}
                        amountCents={selected.expense.amountCents}
                        deletedFileCount={filesDeletedWith(files, [
                          { kind: "expense", id: selected.expense.id }
                        ])}
                        afterHref={listHref}
                      />
                    </div>
                  </article>
                )}
              </>
            ) : (
              <p className="text-sm text-muted">Select an entry to see its details and costs.</p>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
