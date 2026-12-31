import {
  FACTORY_SOURCE_LABELS,
  factoryFactGroups,
  vehicleImageAlt,
  vehicleImageMirrored,
  type FactoryFactGroupView,
  type FactorySpecificationView
} from "@mboard/domain";
import { FileSliders } from "lucide-react";
import Link from "next/link";

import { AttachmentsSection } from "@/components/attachments/attachments-section";
import { EditFactoryLauncher, ImportArchiveLauncher } from "@/components/factory/factory-dialogs";
import { FactGroupColumns } from "@/components/factory/fact-group-columns";
import { OptionCodesCard } from "@/components/factory/option-codes";
import { HeroImageRow, MIRRORED_CLASS, heroImageClassName } from "@/components/hero-image-row";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { attachmentPanel } from "@/lib/attachment-context";
import { FACTORY_EMPTY_LINE, FACTORY_EMPTY_LINE_MANUAL } from "@/lib/factory-presentation";
import { pageActionButtonClassName, pageActionRowClassName } from "@/lib/page-actions";
import { cn } from "@/lib/utils";
import { vehicleImageUrl } from "@/lib/server/factory-routes";
import { requirePrincipal } from "@/lib/server/session";
import {
  attachmentService,
  factorySpecificationService,
  overviewService,
  vehicleService
} from "@/lib/server/services";

const TITLE = "Factory Specification";

/**
 * M10a follow-up: the text sets the card height. From a 640 px content width (container query,
 * as the Overview hero) the car sits in the free space to the right of the text, at most 10 rem
 * (160 px) tall and reaching 20 px into the vertical padding, with the space left over split 3:1
 * either side of it (at least 16 px to the card's inner right edge, `HeroImageRow`); narrower
 * cards show it above the text at 88 % of the inner width (at most 28 rem). Never mirrored here;
 * sized by the trimmed image's own aspect ratio.
 */
function FactoryHero({ view }: { view: FactorySpecificationView }) {
  const { hero, image, vehicle } = view;
  return (
    <Card className="@container mb-4 overflow-hidden p-4 sm:p-6" data-testid="factory-hero">
      <div className="flex flex-col gap-4 @[40rem]:flex-row @[40rem]:items-center @[40rem]:gap-6">
        <div
          className="min-w-0 @[40rem]:max-w-[60%] @[40rem]:flex-none"
          data-testid="factory-hero-text"
        >
          <h2 className="break-words text-2xl font-bold tracking-tight sm:text-3xl">
            {hero.title}
          </h2>
          {hero.meta ? (
            <p className="mt-1.5 break-words text-sm text-muted" data-testid="factory-meta">
              {hero.meta}
            </p>
          ) : null}
          {hero.paint ? (
            <p className="mt-3 break-words text-sm" data-testid="factory-paint">
              {hero.paint.value}
              {hero.paint.code ? (
                <span className="ml-2 font-mono text-xs text-muted">{hero.paint.code}</span>
              ) : null}
            </p>
          ) : null}
          {hero.built ? (
            <p className="mt-1 text-sm text-muted" data-testid="factory-built">
              {hero.built}
            </p>
          ) : null}
        </div>
        {image ? (
          <div className="order-first @[40rem]:relative @[40rem]:order-none @[40rem]:-my-5 @[40rem]:min-w-0 @[40rem]:flex-1 @[40rem]:self-stretch">
            <HeroImageRow>
              {/* eslint-disable-next-line @next/next/no-img-element -- private, authenticated image route */}
              <img
                src={vehicleImageUrl(vehicle.id, image.attachmentId)}
                alt={vehicleImageAlt(image.source, "factory", vehicle.model)}
                className={cn(
                  vehicleImageMirrored(image.source, "factory") && MIRRORED_CLASS,
                  "@[40rem]:h-[min(100%,10rem)]",
                  heroImageClassName
                )}
                data-testid="factory-image"
              />
            </HeroImageRow>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function FactGroupCard({ group }: { group: FactoryFactGroupView }) {
  return (
    <Card className="min-w-0 p-4 sm:p-5" data-testid={`fact-group-${group.group}`}>
      <h2 className="text-lg font-semibold">{group.label}</h2>
      <dl className="mt-2 divide-y divide-border/60">
        {group.rows.map((row) => (
          <div
            key={row.key === "custom" ? `custom-${row.label}` : row.key}
            className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2"
            data-testid="fact-row"
          >
            <dt className="text-sm text-muted">{row.label}</dt>
            <dd className="min-w-0 break-words text-right text-sm">
              <span data-testid="fact-value">{row.value}</span>
              {row.code ? (
                <span className="ml-2 font-mono text-xs text-muted">{row.code}</span>
              ) : null}
              {row.source ? (
                <span className="ml-2 text-[11px] text-muted" data-testid="fact-source">
                  {FACTORY_SOURCE_LABELS[row.source]}
                </span>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

export default async function FactorySpecificationPage() {
  const principal = await requirePrincipal();
  const vehicle = await vehicleService.selected(principal);
  if (!vehicle)
    return (
      <>
        <PageHeader title={TITLE} icon={FileSliders} />
        <Card>
          <CardContent className="p-5 text-sm text-muted">
            Add or select a vehicle in{" "}
            <Link className="text-accent underline" href="/settings/garage">
              Settings
            </Link>{" "}
            to record its factory specification.
          </CardContent>
        </Card>
      </>
    );

  const [view, files, bmwData] = await Promise.all([
    factorySpecificationService.view(principal, vehicle.id),
    attachmentService.vehicleAttachments(principal, vehicle.id),
    overviewService.bmwData(principal, vehicle.id)
  ]);
  if (!view || !files) return null;
  const groups = factoryFactGroups(view.facts, view.vehicle.vin);
  const documents = attachmentPanel(files, { kind: "factory_specification", id: vehicle.id });
  // The archive import: a button for a car with BMW data now or before, else one quiet line (M12i).
  const hadLink = bmwData?.hadLink === true;
  const importLine = hadLink ? null : (
    <p className="text-sm text-muted" data-testid="import-archive-line">
      Have a BMW CarData archive?{" "}
      <ImportArchiveLauncher vehicleId={vehicle.id} vin={view.vehicle.vin} asLink />
    </p>
  );
  // The vehicle image is linked as the vehicle image; it is not offered again as a document.
  const imageId = view.image?.attachmentId ?? null;
  const documentPanel = {
    ...documents,
    available: documents.available.filter((file) => file.id !== imageId)
  };

  return (
    <>
      <PageHeader title={TITLE} icon={FileSliders} />
      <div data-testid="page-actions" className={pageActionRowClassName}>
        {hadLink ? (
          <ImportArchiveLauncher
            vehicleId={vehicle.id}
            vin={view.vehicle.vin}
            className={pageActionButtonClassName}
          />
        ) : null}
        <EditFactoryLauncher
          vehicleId={vehicle.id}
          vin={view.vehicle.vin}
          facts={view.facts.map((fact) => ({
            key: fact.key,
            label: fact.label,
            value: fact.value,
            code: fact.code,
            source: fact.source
          }))}
          image={view.image ? { linkCount: view.image.linkCount, source: view.image.source } : null}
          className={pageActionButtonClassName}
        />
      </div>
      {view.empty ? (
        <Card className="mb-4" data-testid="factory-empty">
          <CardContent className="space-y-3 p-5 text-sm">
            <p className="font-medium">No factory data yet.</p>
            <p className="text-muted">{hadLink ? FACTORY_EMPTY_LINE : FACTORY_EMPTY_LINE_MANUAL}</p>
            {importLine}
          </CardContent>
        </Card>
      ) : (
        <FactoryHero view={view} />
      )}
      {groups.some((group) => group.rows.some((row) => row.key !== "vin")) ? (
        <div className="mb-4">
          <FactGroupColumns layout="page" testId="fact-groups">
            {groups.map((group) => (
              <FactGroupCard key={group.group} group={group} />
            ))}
          </FactGroupColumns>
        </div>
      ) : null}
      <div className="mb-4">
        <OptionCodesCard vehicleId={vehicle.id} options={view.options} />
      </div>
      <Card className="p-4 sm:p-5" data-testid="factory-documents">
        <AttachmentsSection
          vehicleId={vehicle.id}
          data={documentPanel}
          recordLabel="the factory specification"
          title="Build sheet and documents"
          headingLevel={2}
          id="documents"
        />
      </Card>
      {view.empty ? null : importLine ? <div className="mt-4">{importLine}</div> : null}
    </>
  );
}
