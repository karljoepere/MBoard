import {
  coverageLabel,
  expenseCategoryLabel,
  formatTireSize,
  installedDateLabel,
  modificationCategoryLabel,
  pointKmLabel,
  removedLabel,
  vehicleImageAlt,
  vehicleImageMirrored,
  type GuestAlbum,
  type GuestDocument,
  type GuestEvent,
  type GuestFactory,
  type GuestModification,
  type GuestSpending,
  type GuestTireSet,
  type GuestView
} from "@mboard/domain";
import { FileText, Image as ImageIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Brand } from "@/components/brand";
import { FactGroupColumns } from "@/components/factory/fact-group-columns";
import { HeroImageRow, MIRRORED_CLASS, heroImageClassName } from "@/components/hero-image-row";
import { PriorityBadge } from "@/components/maintenance/priority-badge";
import { DueProgress, DueStatusBadge } from "@/components/maintenance/schedule-status";
import { ClampedText } from "@/components/share/clamped-text";
import { GuestAlbumPhotos } from "@/components/share/guest-album";
import { ShowAll } from "@/components/share/show-all";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";
import { Disclosure } from "@/components/ui/disclosure";
import { ACTION_ITEM_KIND_LABEL } from "@/lib/action-item-presentation";
import { photoAccessibleName, photoCountLabel, photoDateLabel } from "@/lib/gallery-presentation";
import {
  formatCalendarDate,
  formatDateRange,
  formatKm,
  formatKmWithPrecision,
  lastPerformedShortText,
  previousOwnersHeading,
  primaryDueLine
} from "@/lib/maintenance-presentation";
import {
  GUEST_SECTIONS,
  guestCostText,
  guestModificationDetail,
  guestSections,
  guestWheelsLine,
  type GuestSectionKey
} from "@/lib/share-presentation";
import { formatCalendarDay } from "@/lib/time-format";
import {
  distanceNote,
  distanceOnTiresLine,
  tireStatusLabel,
  tireTypeText
} from "@/lib/tire-presentation";

/** Service events shown before "Show all" (M11b follow-up: 10, was 20). */
const EVENTS_SHOWN = 10;

const focusRing = "rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function fileUrl(kind: "image" | "photo" | "document", id: string, size?: "thumb" | "full") {
  return `/share/files/${kind}/${id}${size ? `?size=${size}` : ""}`;
}

function Section({ id, children }: { id: GuestSectionKey; children: ReactNode }) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-heading`}
      data-testid={`guest-${id}`}
      className="scroll-mt-4"
    >
      <h2 id={`${id}-heading`} className="mb-3 text-xl font-bold tracking-tight">
        {GUEST_SECTIONS[id]}
      </h2>
      {children}
    </section>
  );
}

/**
 * Card grids (M11b follow-up): one column below 640 px, then two (three from 1024 px where
 * allowed), never more columns than cards, so a single card fills the row and an odd last card
 * stays on the left at normal width.
 */
function gridClassName(count: number, most: 2 | 3): string {
  if (count <= 1) return "grid gap-3";
  if (most === 3 && count >= 3) return "grid gap-3 sm:grid-cols-2 lg:grid-cols-3";
  return "grid gap-3 sm:grid-cols-2";
}

function CardGrid({
  count,
  most = 2,
  testId,
  children
}: {
  count: number;
  most?: 2 | 3;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <ul className={gridClassName(count, most)} data-testid={testId}>
      {children}
    </ul>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted">{children}</p>;
}

/** The owner's free text, with its line breaks. */
function Notes({ children }: { children: string }) {
  return <p className="mt-2 whitespace-pre-line break-words text-sm text-muted">{children}</p>;
}

function Cost({ children }: { children: ReactNode }) {
  return (
    <p className="mt-2 text-sm font-semibold tabular-nums" data-testid="guest-cost">
      {children}
    </p>
  );
}

function Documents({ documents }: { documents: GuestDocument[] | undefined }) {
  if (!documents || documents.length === 0) return null;
  return (
    <ul className="mt-2 space-y-1" aria-label="Documents" data-testid="guest-documents">
      {documents.map((file) => {
        const Icon = file.kind === "image" ? ImageIcon : FileText;
        return (
          <li key={file.id}>
            <a
              href={fileUrl("document", file.id)}
              target="_blank"
              rel="noopener noreferrer"
              className={`inline-flex min-h-11 max-w-full items-center gap-2 text-sm text-accent hover:underline ${focusRing}`}
            >
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{file.name}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** A collapsed group; works without JavaScript. */
function Group({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <Disclosure heading={heading} className="mt-4">
      {children}
    </Disclosure>
  );
}

function Summary({ view }: { view: GuestView }) {
  const { model, facts, odometer, tires, vin, imageId, imageIsOwn } = view.summary;
  const imageSource = imageIsOwn ? "owner" : "cardata_archive";
  const rows: Array<{ label: string; value: ReactNode }> = [
    {
      label: "Odometer",
      value: odometer ? (
        <>
          {formatKm(odometer.km)}{" "}
          <span className="font-normal text-muted">on {formatCalendarDate(odometer.on)}</span>
        </>
      ) : (
        "Unknown"
      )
    },
    { label: "Tires on the car", value: tires ?? "Unknown" },
    ...(vin ? [{ label: "VIN", value: <span className="font-mono">{vin}</span> }] : [])
  ];
  return (
    <Card
      className="@container relative isolate overflow-hidden p-4 sm:p-6"
      data-testid="guest-summary"
    >
      <div
        className="absolute inset-0 -z-10 bg-[radial-gradient(circle_at_76%_44%,rgba(40,85,169,0.42),transparent_24rem),linear-gradient(115deg,rgba(23,26,33,0.98),rgba(9,12,16,0.76))]"
        aria-hidden="true"
      />
      <div className="flex flex-col gap-4 @[40rem]:flex-row @[40rem]:items-center @[40rem]:gap-6">
        <div className="min-w-0 @[40rem]:max-w-[60%] @[40rem]:flex-none">
          <h1 className="break-words text-2xl font-bold tracking-tight sm:text-3xl">{model}</h1>
          {facts.length > 0 ? (
            <p className="mt-1.5 break-words text-sm text-muted" data-testid="guest-facts">
              {facts.join(" · ")}
            </p>
          ) : null}
          <dl className="mt-4 space-y-2 text-sm">
            {rows.map(({ label, value }) => (
              <div key={label}>
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="break-words font-semibold">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
        {imageId ? (
          <div className="order-first @[40rem]:relative @[40rem]:order-none @[40rem]:-my-5 @[40rem]:min-w-0 @[40rem]:flex-1 @[40rem]:self-stretch">
            <HeroImageRow>
              {/* eslint-disable-next-line @next/next/no-img-element -- a private image route */}
              <img
                src={fileUrl("image", imageId)}
                alt={vehicleImageAlt(imageSource, "guest", model)}
                className={cn(
                  vehicleImageMirrored(imageSource, "guest") && MIRRORED_CLASS,
                  "@[40rem]:h-[min(100%,12rem)]",
                  heroImageClassName
                )}
                data-testid="guest-image"
              />
            </HeroImageRow>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function EventCard({ event }: { event: GuestEvent }) {
  const coverage = coverageLabel(event.coverage);
  return (
    <Card className="p-4" data-testid="guest-event">
      <p className="break-words text-sm">
        <span className="font-semibold">
          {formatDateRange(event.occurredOn, event.occurredOnLatest)}
        </span>
        <span className="text-muted">
          {[
            event.odometerKm === null
              ? null
              : formatKmWithPrecision(event.odometerKm, event.odometerPrecision),
            event.performer
          ]
            .filter(Boolean)
            .map((part) => ` · ${part}`)
            .join("")}
        </span>
      </p>
      <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm">
        {event.workItems.map((item, index) => (
          <li key={index} className="break-words">
            {item.description}
            {item.performed ? null : <span className="text-muted"> · not performed</span>}
          </li>
        ))}
      </ul>
      {coverage ? <p className="mt-2 text-sm text-success">{coverage}</p> : null}
      {event.notes ? <Notes>{event.notes}</Notes> : null}
      {event.cost ? <Cost>{guestCostText(event.cost)}</Cost> : null}
      <Documents documents={event.documents} />
    </Card>
  );
}

function HistorySection({ history }: { history: NonNullable<GuestView["history"]> }) {
  const { events, previousOwners } = history;
  return (
    <Section id="history">
      {events.length > 0 ? (
        <ShowAll
          className="space-y-3"
          initial={EVENTS_SHOWN}
          items={events.map((event, index) => (
            <EventCard key={index} event={event} />
          ))}
        />
      ) : (
        <Empty>No service history recorded.</Empty>
      )}
      {previousOwners.length > 0 ? (
        <Group heading={previousOwnersHeading(previousOwners.length)}>
          <ol className="space-y-3">
            {previousOwners.map((event, index) => (
              <li key={index}>
                <EventCard event={event} />
              </li>
            ))}
          </ol>
        </Group>
      ) : null}
    </Section>
  );
}

function ServiceCard({
  name,
  evaluation
}: NonNullable<GuestView["maintenance"]>["services"][number]) {
  const main = primaryDueLine(evaluation);
  return (
    <Card className="h-full p-4 text-sm" data-testid="guest-service">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 break-words font-semibold">{name}</p>
        <DueStatusBadge status={evaluation.status} partial={evaluation.partial} />
      </div>
      <DueProgress evaluation={evaluation} label={name} />
      {main ? (
        <p className="mt-2" data-testid="guest-service-main">
          {main}
        </p>
      ) : null}
      <p className="mt-1 text-xs text-muted">{lastPerformedShortText(evaluation.lastPerformed)}</p>
    </Card>
  );
}

function MaintenanceSection({
  maintenance
}: {
  maintenance: NonNullable<GuestView["maintenance"]>;
}) {
  const { services, items } = maintenance;
  return (
    <Section id="maintenance">
      <div className="space-y-5">
        <div>
          <h3 className="mb-2 text-sm font-semibold">Upcoming services</h3>
          {services.length > 0 ? (
            <CardGrid count={services.length}>
              {services.map((service, index) => (
                <li key={index} className="min-w-0">
                  <ServiceCard {...service} />
                </li>
              ))}
            </CardGrid>
          ) : (
            <Empty>No service schedules recorded.</Empty>
          )}
        </div>
        <div>
          <h3 className="mb-2 text-sm font-semibold">Open issues and tasks</h3>
          {items.length > 0 ? (
            <CardGrid count={items.length}>
              {items.map((item, index) => (
                <li key={index} className="min-w-0">
                  <Card className="h-full p-4 text-sm" data-testid="guest-action-item">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="break-words font-semibold">{item.title}</p>
                        <p className="text-xs text-muted">
                          {ACTION_ITEM_KIND_LABEL[item.kind]}
                          {item.inProgress ? " · In progress" : ""}
                        </p>
                      </div>
                      <PriorityBadge priority={item.priority} />
                    </div>
                    {item.description ? (
                      <ClampedText className="mt-2">{item.description}</ClampedText>
                    ) : null}
                  </Card>
                </li>
              ))}
            </CardGrid>
          ) : (
            <Empty>No open issues or tasks.</Empty>
          )}
        </div>
      </div>
    </Section>
  );
}

function SpendingSection({ spending }: { spending: GuestSpending }) {
  const { since, total, categories } = spending;
  return (
    <Section id="spending">
      <Card className="p-4 sm:p-5">
        {since ? <p className="text-sm text-muted">Since {formatCalendarDate(since)}</p> : null}
        {total ? (
          <p className="mt-1 text-2xl font-bold tabular-nums" data-testid="guest-total">
            {guestCostText(total)}
          </p>
        ) : (
          <p className="mt-1 text-sm">No costs recorded.</p>
        )}
        {categories.length > 0 ? (
          <dl className="mt-3 divide-y divide-border/60">
            {categories.map(({ category, cost }) => (
              <div
                key={category}
                className="flex flex-wrap items-baseline justify-between gap-x-4 py-2 text-sm"
              >
                <dt className="text-muted">{expenseCategoryLabel(category)}</dt>
                <dd className="tabular-nums">{guestCostText(cost)}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        <p className="mt-3 text-xs text-muted">
          Purchase, fuel, insurance and taxes aren&apos;t included.
        </p>
      </Card>
    </Section>
  );
}

function ModificationCard({ modification }: { modification: GuestModification }) {
  const installed = [
    // Without the acquisition date, which only "Spent on the car" may show.
    installedDateLabel(modification, null),
    pointKmLabel(modification.installed)
  ].filter(Boolean);
  const removed = [removedLabel(modification), pointKmLabel(modification.removed)].filter(Boolean);
  const cost =
    modification.cost?.kind === "came_with_car"
      ? "Came with the car"
      : modification.cost?.kind === "recorded"
        ? guestCostText(modification.cost.cost)
        : null;
  return (
    <Card className="h-full p-4 text-sm" data-testid="guest-modification">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 break-words font-semibold">{modification.name}</p>
        {cost ? (
          <p className="shrink-0 text-right font-semibold tabular-nums" data-testid="guest-cost">
            {cost}
          </p>
        ) : null}
      </div>
      <p className="mt-0.5 break-words text-muted">
        {guestModificationDetail(modification, modificationCategoryLabel(modification.category))}
      </p>
      {modification.fittedBeforeOwnership ? (
        <p className="mt-1 text-muted">Fitted before ownership</p>
      ) : installed.length > 0 ? (
        <p className="mt-1 text-muted">Installed {installed.join(" · ")}</p>
      ) : null}
      {modification.status === "removed" && removed.length > 0 ? (
        <p className="mt-1 text-muted">{removed.join(" · ")}</p>
      ) : null}
      {modification.originalPartKept === true ? (
        <p className="mt-1 text-success">Original part kept</p>
      ) : null}
      {modification.notes ? <ClampedText className="mt-2">{modification.notes}</ClampedText> : null}
      <Documents documents={modification.documents} />
    </Card>
  );
}

function ModificationsSection({
  modifications
}: {
  modifications: NonNullable<GuestView["modifications"]>;
}) {
  const { installed, removed } = modifications;
  const list = (entries: GuestModification[]) => (
    <CardGrid count={entries.length}>
      {entries.map((modification, index) => (
        <li key={index} className="min-w-0">
          <ModificationCard modification={modification} />
        </li>
      ))}
    </CardGrid>
  );
  return (
    <Section id="modifications">
      {installed.length > 0 ? list(installed) : <Empty>No modifications installed.</Empty>}
      {removed.length > 0 ? (
        <Group heading={`Removed · ${removed.length}`}>{list(removed)}</Group>
      ) : null}
    </Section>
  );
}

function TiresSection({ sets }: { sets: GuestTireSet[] }) {
  return (
    <Section id="tires">
      {sets.length > 0 ? (
        <CardGrid count={sets.length} most={3} testId="guest-tire-grid">
          {sets.map((set, index) => {
            const front = formatTireSize(set.front);
            const rear = formatTireSize(set.rear);
            const note = distanceNote(set.distance);
            return (
              <li key={index} className="min-w-0">
                <Card className="h-full p-4 text-sm" data-testid="guest-tire-set">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <p className="min-w-0 break-words font-semibold">{set.name}</p>
                    <span
                      className={
                        set.status === "on_car"
                          ? "rounded-full border border-success/40 px-2 py-0.5 text-xs font-semibold text-success"
                          : "rounded-full border border-border px-2 py-0.5 text-xs font-semibold text-muted"
                      }
                    >
                      {tireStatusLabel(set.status)}
                    </span>
                  </div>
                  <p className="mt-1 text-muted">{tireTypeText(set.type)}</p>
                  <p className="text-muted">
                    {front === rear ? front : `Front ${front}, rear ${rear}`}
                  </p>
                  <p className="break-words text-muted">{guestWheelsLine(set.wheels)}</p>
                  <p className="mt-1">
                    {distanceOnTiresLine(set.distance)}
                    {note ? <span className="text-muted"> ({note.toLowerCase()})</span> : null}
                  </p>
                  {set.cost ? <Cost>{guestCostText(set.cost)}</Cost> : null}
                  <Documents documents={set.documents} />
                </Card>
              </li>
            );
          })}
        </CardGrid>
      ) : (
        <Empty>No tire sets recorded.</Empty>
      )}
    </Section>
  );
}

function FactorySection({ factory }: { factory: GuestFactory }) {
  const { groups, options, documents } = factory;
  return (
    <Section id="factory">
      {groups.length === 0 && options.length === 0 ? (
        <Empty>No factory specification recorded.</Empty>
      ) : null}
      {groups.length > 0 ? (
        <FactGroupColumns layout="guest" testId="guest-fact-groups">
          {groups.map((group) => (
            <Card key={group.label} className="min-w-0 p-4" data-testid="guest-fact-group">
              <h3 className="font-semibold">{group.label}</h3>
              <dl className="mt-1 divide-y divide-border/60">
                {group.rows.map((row) => (
                  <div
                    key={row.label}
                    className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 py-2 text-sm"
                  >
                    <dt className="text-muted">{row.label}</dt>
                    <dd className="min-w-0 break-words text-right">
                      {row.value}
                      {row.code ? (
                        <span className="ml-2 font-mono text-xs text-muted">{row.code}</span>
                      ) : null}
                    </dd>
                  </div>
                ))}
              </dl>
            </Card>
          ))}
        </FactGroupColumns>
      ) : null}
      {options.length > 0 ? (
        <Card className="mt-3 p-4">
          <h3 className="font-semibold">Option codes</h3>
          <div className="mt-2 space-y-4">
            {options.map((group) => (
              <div key={group.label}>
                <h4 className="text-sm text-muted">{group.label}</h4>
                <ul className="mt-1 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                  {group.options.map((option) => (
                    <li key={option.code} className="flex min-w-0 gap-3">
                      <span className="w-10 shrink-0 font-mono text-muted">{option.code}</span>
                      <span className="min-w-0 break-words">{option.name ?? "Unknown option"}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Card>
      ) : null}
      <Documents documents={documents} />
    </Section>
  );
}

function PhotosSection({ albums }: { albums: GuestAlbum[] }) {
  return (
    <Section id="photos">
      <div className="space-y-6">
        {albums.map((album, index) => (
          <div key={index} data-testid="guest-album">
            <h3 className="break-words font-semibold">
              {album.name}{" "}
              <span className="text-sm font-normal text-muted">
                {photoCountLabel(album.photos.length)}
              </span>
            </h3>
            <GuestAlbumPhotos
              name={album.name}
              photos={album.photos.map((photo) => ({
                id: photo.id,
                thumbnailUrl: fileUrl("photo", photo.id, "thumb"),
                fullUrl: fileUrl("photo", photo.id, "full"),
                width: photo.width,
                height: photo.height,
                name: photoAccessibleName(photo),
                caption: photo.caption,
                date: photoDateLabel(photo),
                place: photo.place ?? null
              }))}
            />
          </div>
        ))}
      </div>
    </Section>
  );
}

/** Milestone 11b: what a guest link shows; everything comes from the guest view model. */
export function GuestPage({ view }: { view: GuestView }) {
  const sections = guestSections(view);
  return (
    <div className="mx-auto w-full max-w-[960px] px-4 pb-10 pt-[calc(1rem+env(safe-area-inset-top))] sm:px-6">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <Brand compact />
        <p className="text-sm text-muted">
          Shared read-only · expires {formatCalendarDay(view.expiresAt)}
        </p>
      </header>
      <main>
        <Summary view={view} />
        {sections.length > 0 ? (
          <nav aria-label="On this page" className="mt-3">
            <ul className="flex flex-wrap gap-x-5">
              {sections.map((key) => (
                <li key={key}>
                  <a
                    href={`#${key}`}
                    className={`inline-flex min-h-11 items-center text-sm font-semibold text-accent hover:underline ${focusRing}`}
                  >
                    {GUEST_SECTIONS[key]}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
        <div className="mt-6 space-y-10">
          {view.history ? <HistorySection history={view.history} /> : null}
          {view.maintenance ? <MaintenanceSection maintenance={view.maintenance} /> : null}
          {view.spending ? <SpendingSection spending={view.spending} /> : null}
          {view.modifications ? <ModificationsSection modifications={view.modifications} /> : null}
          {view.wheelsTires ? <TiresSection sets={view.wheelsTires.sets} /> : null}
          {view.factory ? <FactorySection factory={view.factory} /> : null}
          {view.albums ? <PhotosSection albums={view.albums} /> : null}
        </div>
      </main>
      <footer className="mt-12 border-t border-border pt-4 text-xs text-muted">
        Read-only view from MBoard. Information is shown as recorded by the owner.
      </footer>
    </div>
  );
}
