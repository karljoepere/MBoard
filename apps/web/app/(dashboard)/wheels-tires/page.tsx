import {
  formatWheelSpec,
  tireSetName,
  wheelSetName,
  type TireSetView,
  type WheelSetView
} from "@mboard/domain";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { TireIcon } from "@/components/icons/tire-icon";
import { CurrentSetup } from "@/components/tires/current-setup";
import {
  SwitchTiresLauncher,
  TireActionButton,
  TireSetLauncher,
  WheelSetLauncher
} from "@/components/tires/launchers";
import { TireSetDetail } from "@/components/tires/tire-set-detail";
import { TireTypeBadge } from "@/components/tires/tire-type-icon";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { attachmentPanel } from "@/lib/attachment-context";
import { tireApiPath } from "@/lib/client/tire-forms";
import { pageActionButtonClassName, pageActionRowClassName } from "@/lib/page-actions";
import { requirePrincipal } from "@/lib/server/session";
import { attachmentService, tireService, vehicleService } from "@/lib/server/services";
import { tireContextFromView, wheelSetDraft, type TireContext } from "@/lib/tire-context";
import {
  distanceNote,
  formatTireDistance,
  spacersLine,
  tireStatusLabel,
  wheelUsedByLines
} from "@/lib/tire-presentation";
import { cn } from "@/lib/utils";

const DESCRIPTION =
  "The tires on the car, your stored and archived sets, and the wheels they are mounted on. Distance follows the tires.";

function TireSetRow({ view }: { view: TireSetView }) {
  const name = tireSetName(view.set);
  const note = distanceNote(view.breakdown.distance);
  return (
    <li>
      <Link
        href={`/wheels-tires?set=${encodeURIComponent(view.set.id)}`}
        className="flex min-h-14 items-center gap-3 rounded-xl px-3 py-2 hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`${name}, ${tireStatusLabel(view.status)}`}
        data-testid="tire-set-row"
      >
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
            <TireTypeBadge type={view.set.type} />
            {view.status === "on_car" ? (
              <span className="rounded-full border border-accent/40 px-2 text-[11px] font-semibold text-accent">
                On car
              </span>
            ) : null}
          </span>
          <span className="block break-words font-medium">{name}</span>
          <span className="block text-xs text-muted">
            {view.wheels ? `On ${wheelSetName(view.wheels)} wheels` : "Not mounted on wheels"}
          </span>
        </span>
        <span className="shrink-0 text-right text-sm">
          <span className="block font-semibold">{formatTireDistance(view.breakdown.distance)}</span>
          {note ? <span className="block text-[11px] text-muted">{note}</span> : null}
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
      </Link>
    </li>
  );
}

/*
 * Wheels list (M6 follow-up): one row per wheel set with aligned columns Name | Front | Rear |
 * Spacers | Used by | actions and light row separators. It is an ARIA table built from CSS grid
 * (rows use a subgrid so the columns align; explicit roles keep the table semantics). Below 768 px
 * each row becomes a compact stacked block whose values carry their own visible labels.
 *
 * One shared column layout for the active and the archived table: every column has a width that
 * does not depend on its content (fractions with a 0 minimum and a fixed actions column wide
 * enough for the stacked buttons until 1024 px and Edit + Archive + Delete in a row from 1024 px),
 * so both tables, which have the same width, line up exactly.
 */
const WHEEL_COLUMNS =
  "md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1.3fr)_6.5rem] lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1.3fr)_13rem]";

function WheelCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="cell" className="flex min-w-0 gap-3 md:block">
      <span className="w-16 shrink-0 text-muted md:hidden">{label}</span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

function WheelRow({ entry, vehicleId }: { entry: WheelSetView; vehicleId: string }) {
  const { wheels } = entry;
  const archived = wheels.archivedAt !== null;
  return (
    <div
      role="row"
      className="space-y-1 border-b border-border/60 py-3 text-sm last:border-b-0 md:col-span-6 md:grid md:grid-cols-subgrid md:items-center md:space-y-0"
      data-testid="wheel-set-row"
    >
      <div role="rowheader" className="break-words font-medium">
        {wheelSetName(wheels)}
      </div>
      <WheelCell label="Front">{formatWheelSpec(wheels.front) ?? "Spec not recorded"}</WheelCell>
      <WheelCell label="Rear">{formatWheelSpec(wheels.rear) ?? "Spec not recorded"}</WheelCell>
      <WheelCell label="Spacers">
        <span data-testid="wheel-spacers">
          {spacersLine(wheels.frontSpacerMm, wheels.rearSpacerMm)}
        </span>
      </WheelCell>
      <WheelCell label="Used by">
        <span data-testid="wheel-used-by">
          {wheelUsedByLines(entry.referencedBy).map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        </span>
      </WheelCell>
      <div
        role="cell"
        className="flex flex-wrap gap-2 pt-1 md:flex-col md:items-end md:pt-0 lg:flex-row lg:justify-end"
      >
        <WheelSetLauncher
          vehicleId={vehicleId}
          label="Edit"
          variant="outline"
          size="sm"
          initial={{ id: wheels.id, draft: wheelSetDraft(wheels) }}
        />
        {archived ? (
          <TireActionButton
            url={tireApiPath(vehicleId, "wheel-sets", wheels.id, "unarchive")}
            method="POST"
            triggerLabel="Unarchive"
            title="Unarchive these wheels?"
            description={<p>They can be chosen for tire sets again.</p>}
            confirmLabel="Unarchive"
          />
        ) : !entry.usedBy ? (
          <TireActionButton
            url={tireApiPath(vehicleId, "wheel-sets", wheels.id, "archive")}
            method="POST"
            triggerLabel="Archive"
            title="Archive these wheels?"
            description={
              <p>Past usage periods keep them; they are no longer offered for tire sets.</p>
            }
            confirmLabel="Archive"
          />
        ) : null}
        {entry.deletable ? (
          <TireActionButton
            url={tireApiPath(vehicleId, "wheel-sets", wheels.id)}
            method="DELETE"
            triggerLabel="Delete"
            title="Delete these wheels?"
            description={<p>They were never used by a tire set.</p>}
            confirmLabel="Delete wheels"
            destructive
          />
        ) : null}
      </div>
    </div>
  );
}

function WheelsTable({
  rows,
  vehicleId,
  label,
  testId
}: {
  rows: WheelSetView[];
  vehicleId: string;
  label: string;
  testId: string;
}) {
  return (
    <div
      role="table"
      aria-label={label}
      data-testid={testId}
      className={cn("mt-1 md:grid md:gap-x-4", WHEEL_COLUMNS)}
    >
      <div
        role="row"
        className="hidden border-b border-border/60 pb-2 text-xs font-medium text-muted md:col-span-6 md:grid md:grid-cols-subgrid"
      >
        <span role="columnheader">Name</span>
        <span role="columnheader">Front</span>
        <span role="columnheader">Rear</span>
        <span role="columnheader">Spacers</span>
        <span role="columnheader">Used by</span>
        <span role="columnheader">
          <span className="sr-only">Actions</span>
        </span>
      </div>
      {rows.map((entry) => (
        <WheelRow key={entry.wheels.id} entry={entry} vehicleId={vehicleId} />
      ))}
    </div>
  );
}

function WheelsList({ wheels, vehicleId }: { wheels: WheelSetView[]; vehicleId: string }) {
  const active = wheels.filter((entry) => entry.wheels.archivedAt === null);
  const archived = wheels.filter((entry) => entry.wheels.archivedAt !== null);
  return (
    <Card className="mt-4 p-4 sm:p-5" aria-labelledby="wheels-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="wheels-heading" className="text-lg font-semibold">
          Wheels
        </h2>
        <WheelSetLauncher vehicleId={vehicleId} label="Add wheels" variant="outline" size="sm" />
      </div>
      {active.length === 0 ? (
        <p className="mt-2 text-sm text-muted">No wheels recorded yet.</p>
      ) : (
        <WheelsTable rows={active} vehicleId={vehicleId} label="Wheels" testId="wheels-table" />
      )}
      {archived.length > 0 ? (
        <details className="mt-2" data-testid="archived-wheels" suppressHydrationWarning>
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold text-accent">
            Archived wheels ({archived.length})
          </summary>
          <WheelsTable
            rows={archived}
            vehicleId={vehicleId}
            label="Archived wheels"
            testId="archived-wheels-table"
          />
        </details>
      ) : null}
    </Card>
  );
}

function TireSetsList({ sets }: { sets: TireSetView[] }) {
  const active = sets.filter((view) => view.status !== "archived");
  const archived = sets.filter((view) => view.status === "archived");
  return (
    <Card
      className="min-w-0 p-4 sm:p-5"
      aria-labelledby="tire-sets-heading"
      data-testid="tire-sets-card"
    >
      <h2 id="tire-sets-heading" className="text-lg font-semibold">
        Tire sets
      </h2>
      {active.length === 0 ? (
        <p className="mt-2 text-sm text-muted">No tire sets on the car or in storage.</p>
      ) : (
        <ul className="mt-2 space-y-1" data-testid="tire-sets">
          {active.map((view) => (
            <TireSetRow key={view.set.id} view={view} />
          ))}
        </ul>
      )}
      {archived.length > 0 ? (
        <details className="mt-2" data-testid="archived-tire-sets" suppressHydrationWarning>
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold text-accent">
            Archived ({archived.length})
          </summary>
          <ul className="space-y-1">
            {archived.map((view) => (
              <TireSetRow key={view.set.id} view={view} />
            ))}
          </ul>
        </details>
      ) : null}
    </Card>
  );
}

function HeaderActions({ context, openAdd }: { context: TireContext; openAdd: boolean }) {
  return (
    <div data-testid="page-actions" className={pageActionRowClassName}>
      <SwitchTiresLauncher context={context} className={pageActionButtonClassName} />
      <TireSetLauncher
        context={context}
        label="Add tire set"
        variant="outline"
        className={pageActionButtonClassName}
        initiallyOpen={openAdd}
      />
    </div>
  );
}

export default async function WheelsTiresPage({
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
        <PageHeader title="Wheels & Tires" description={DESCRIPTION} icon={TireIcon} />
        <Card>
          <CardContent className="p-5 text-sm text-muted">
            Add or select a vehicle in{" "}
            <Link className="text-accent underline" href="/settings/garage">
              Settings
            </Link>{" "}
            to record its tires and wheels.
          </CardContent>
        </Card>
      </>
    );

  const [view, files] = await Promise.all([
    tireService.view(principal, vehicle.id),
    attachmentService.vehicleAttachments(principal, vehicle.id)
  ]);
  if (!view || !files) return null;
  const context = tireContextFromView(view);
  const selectedId = typeof params.set === "string" ? params.set : null;
  const selected = selectedId
    ? view.tireSets.find((entry) => entry.set.id === selectedId)
    : undefined;

  if (selected)
    return (
      <>
        <PageHeader title="Wheels & Tires" description={DESCRIPTION} icon={TireIcon} />
        <TireSetDetail
          view={selected}
          wheelSets={view.wheelSets.map((entry) => entry.wheels)}
          context={context}
          photos={attachmentPanel(files, { kind: "tire_set", id: selected.set.id })}
        />
      </>
    );

  const current = view.current;
  const currentWheels = view.openPeriod
    ? (view.wheelSets.find((entry) => entry.wheels.id === view.openPeriod?.wheelSetId)?.wheels ??
      null)
    : null;
  return (
    <>
      <PageHeader title="Wheels & Tires" description={DESCRIPTION} icon={TireIcon} />
      <HeaderActions context={context} openAdd={params.add === "tire-set"} />
      {/*
       * M6 follow-up: from 1280 px Current setup and Tire sets sit side by side with equal heights
       * (grid items stretch to the row); below 1280 px they stack as before.
       */}
      <div className="grid gap-4 xl:grid-cols-2" data-testid="tire-overview-grid">
        <Card
          className="min-w-0 p-4 sm:p-5"
          aria-labelledby="current-setup-heading"
          data-testid="current-setup-card"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h2 id="current-setup-heading" className="text-lg font-semibold">
              Current setup
            </h2>
            {current ? (
              // "Switch tires" lives in the page header only; the card keeps "Set details".
              <div className="flex items-center" data-testid="current-setup-actions">
                <Link
                  className="inline-flex min-h-11 items-center px-1 text-sm font-semibold text-accent hover:underline"
                  href={`/wheels-tires?set=${encodeURIComponent(current.set.id)}`}
                >
                  Set details
                </Link>
              </div>
            ) : null}
          </div>
          {current ? (
            <CurrentSetup
              set={current.set}
              wheels={currentWheels}
              distance={current.breakdown.distance}
            />
          ) : (
            <div className="space-y-3 text-sm" data-testid="no-current-setup">
              <p className="text-muted">
                No tire set is recorded on the car. Add a tire set, or switch to one you have
                already added.
              </p>
              <div className="flex flex-wrap gap-2">
                <TireSetLauncher context={context} label="Add tire set" size="sm" />
                <SwitchTiresLauncher context={context} variant="outline" size="sm" />
              </div>
            </div>
          )}
        </Card>
        <TireSetsList sets={view.tireSets} />
      </div>
      <WheelsList wheels={view.wheelSets} vehicleId={vehicle.id} />
    </>
  );
}
