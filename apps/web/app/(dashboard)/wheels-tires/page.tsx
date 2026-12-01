import {
  formatWheelSpec,
  tireSetName,
  wheelSetName,
  type TireSetView,
  type WheelSetView
} from "@mboard/domain";
import { ChevronRight, Disc3 } from "lucide-react";
import Link from "next/link";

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
  spacerLine,
  tireStatusLabel
} from "@/lib/tire-presentation";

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

function WheelRow({ entry, vehicleId }: { entry: WheelSetView; vehicleId: string }) {
  const { wheels } = entry;
  const front = formatWheelSpec(wheels.front);
  const rear = formatWheelSpec(wheels.rear);
  const archived = wheels.archivedAt !== null;
  return (
    <li className="space-y-1 py-3" data-testid="wheel-set-row">
      <p className="font-medium">{wheelSetName(wheels)}</p>
      <dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-0.5 text-sm">
        <dt className="text-muted">Front</dt>
        <dd>{front ?? "Spec not recorded"}</dd>
        <dt className="text-muted">Rear</dt>
        <dd>{rear ?? "Spec not recorded"}</dd>
        <dt className="text-muted">Front spacer</dt>
        <dd>{spacerLine(wheels.frontSpacerMm)}</dd>
        <dt className="text-muted">Rear spacer</dt>
        <dd>{spacerLine(wheels.rearSpacerMm)}</dd>
        <dt className="text-muted">Used by</dt>
        <dd>
          {entry.usedBy
            ? `${entry.usedBy.name} (${tireStatusLabel(entry.usedBy.status).toLowerCase()})`
            : "No tire set"}
        </dd>
      </dl>
      <div className="flex flex-wrap gap-2 pt-1">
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
    </li>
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
        <ul className="mt-1 divide-y divide-border">
          {active.map((entry) => (
            <WheelRow key={entry.wheels.id} entry={entry} vehicleId={vehicleId} />
          ))}
        </ul>
      )}
      {archived.length > 0 ? (
        <details className="mt-2" data-testid="archived-wheels" suppressHydrationWarning>
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold text-accent">
            Archived wheels ({archived.length})
          </summary>
          <ul className="divide-y divide-border">
            {archived.map((entry) => (
              <WheelRow key={entry.wheels.id} entry={entry} vehicleId={vehicleId} />
            ))}
          </ul>
        </details>
      ) : null}
    </Card>
  );
}

function TireSetsList({ sets }: { sets: TireSetView[] }) {
  const active = sets.filter((view) => view.status !== "archived");
  const archived = sets.filter((view) => view.status === "archived");
  return (
    <Card className="mt-4 p-4 sm:p-5" aria-labelledby="tire-sets-heading">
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
        <PageHeader title="Wheels & Tires" description={DESCRIPTION} icon={Disc3} />
        <Card>
          <CardContent className="p-5 text-sm text-muted">
            Add or select a vehicle in{" "}
            <Link className="text-accent underline" href="/settings">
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
        <PageHeader title="Wheels & Tires" description={DESCRIPTION} icon={Disc3} />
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
      <PageHeader title="Wheels & Tires" description={DESCRIPTION} icon={Disc3} />
      <HeaderActions context={context} openAdd={params.add === "tire-set"} />
      <Card className="p-4 sm:p-5" aria-labelledby="current-setup-heading">
        <h2 id="current-setup-heading" className="mb-3 text-lg font-semibold">
          Current setup
        </h2>
        {current ? (
          <CurrentSetup
            set={current.set}
            wheels={currentWheels}
            distance={current.breakdown.distance}
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  className="inline-flex min-h-11 items-center px-1 text-sm font-semibold text-accent hover:underline"
                  href={`/wheels-tires?set=${encodeURIComponent(current.set.id)}`}
                >
                  Set details
                </Link>
                <SwitchTiresLauncher context={context} variant="outline" size="sm" />
              </div>
            }
          />
        ) : (
          <div className="space-y-3 text-sm" data-testid="no-current-setup">
            <p className="text-muted">
              No tire set is recorded on the car. Add a tire set, or switch to one you have already
              added.
            </p>
            <div className="flex flex-wrap gap-2">
              <TireSetLauncher context={context} label="Add tire set" size="sm" />
              <SwitchTiresLauncher context={context} variant="outline" size="sm" />
            </div>
          </div>
        )}
      </Card>
      <TireSetsList sets={view.tireSets} />
      <WheelsList wheels={view.wheelSets} vehicleId={vehicle.id} />
    </>
  );
}
