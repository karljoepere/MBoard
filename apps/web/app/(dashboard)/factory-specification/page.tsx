import {
  FACTORY_SOURCE_LABELS,
  factoryFactGroups,
  type FactoryFactGroupView,
  type FactorySpecificationView
} from "@mboard/domain";
import { FileSliders } from "lucide-react";
import Link from "next/link";

import { AttachmentsSection } from "@/components/attachments/attachments-section";
import { EditFactoryLauncher, ImportArchiveLauncher } from "@/components/factory/factory-dialogs";
import { OptionCodesCard } from "@/components/factory/option-codes";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { attachmentPanel } from "@/lib/attachment-context";
import { FACTORY_DESCRIPTION, FACTORY_EMPTY_LINE } from "@/lib/factory-presentation";
import { pageActionButtonClassName, pageActionRowClassName } from "@/lib/page-actions";
import { vehicleImageUrl } from "@/lib/server/factory-routes";
import { requirePrincipal } from "@/lib/server/session";
import {
  attachmentService,
  factorySpecificationService,
  vehicleService
} from "@/lib/server/services";

const TITLE = "Factory Specification";

function FactoryHero({ view }: { view: FactorySpecificationView }) {
  const { hero, image, vehicle } = view;
  return (
    <Card className="mb-4 overflow-hidden p-4 sm:p-6" data-testid="factory-hero">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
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
          // eslint-disable-next-line @next/next/no-img-element -- private, authenticated image route
          <img
            src={vehicleImageUrl(vehicle.id, image.attachmentId)}
            alt={`BMW image of your ${vehicle.model}`}
            width={1000}
            height={600}
            className="order-first h-auto w-full max-w-md self-center object-contain sm:order-none sm:w-[45%] sm:max-w-sm"
            data-testid="factory-image"
          />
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
        <PageHeader title={TITLE} description={FACTORY_DESCRIPTION} icon={FileSliders} />
        <Card>
          <CardContent className="p-5 text-sm text-muted">
            Add or select a vehicle in{" "}
            <Link className="text-accent underline" href="/settings">
              Settings
            </Link>{" "}
            to record its factory specification.
          </CardContent>
        </Card>
      </>
    );

  const [view, files] = await Promise.all([
    factorySpecificationService.view(principal, vehicle.id),
    attachmentService.vehicleAttachments(principal, vehicle.id)
  ]);
  if (!view || !files) return null;
  const groups = factoryFactGroups(view.facts, view.vehicle.vin);
  const documents = attachmentPanel(files, { kind: "factory_specification", id: vehicle.id });
  // The BMW image is linked as the vehicle image; it is not offered again as a document.
  const imageId = view.image?.attachmentId ?? null;
  const documentPanel = {
    ...documents,
    available: documents.available.filter((file) => file.id !== imageId)
  };

  return (
    <>
      <PageHeader title={TITLE} description={FACTORY_DESCRIPTION} icon={FileSliders} />
      <div data-testid="page-actions" className={pageActionRowClassName}>
        <ImportArchiveLauncher
          vehicleId={vehicle.id}
          vin={view.vehicle.vin}
          className={pageActionButtonClassName}
        />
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
          image={view.image ? { linkCount: view.image.linkCount } : null}
          className={pageActionButtonClassName}
        />
      </div>
      {view.empty ? (
        <Card className="mb-4" data-testid="factory-empty">
          <CardContent className="space-y-3 p-5 text-sm">
            <p className="font-medium">No factory data yet.</p>
            <p className="text-muted">{FACTORY_EMPTY_LINE}</p>
          </CardContent>
        </Card>
      ) : (
        <FactoryHero view={view} />
      )}
      {groups.some((group) => group.rows.some((row) => row.key !== "vin")) ? (
        <div className="mb-4 grid gap-4 lg:grid-cols-2" data-testid="fact-groups">
          {groups.map((group) => (
            <FactGroupCard key={group.group} group={group} />
          ))}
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
    </>
  );
}
