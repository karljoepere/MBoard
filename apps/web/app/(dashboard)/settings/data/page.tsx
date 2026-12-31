import { DeleteVehicles } from "@/components/settings/delete-vehicles";
import { ExportDownload } from "@/components/settings/export-download";
import { SettingsSectionPage } from "@/components/settings/settings-shell";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { vehicleImageUrl } from "@/lib/server/factory-routes";
import { requirePrincipal } from "@/lib/server/session";
import { attachmentService, galleryService, vehicleDeletionService } from "@/lib/server/services";
import { storageLine, storageNearlyFull, storagePercent } from "@/lib/settings-presentation";
import { formatCalendarDay } from "@/lib/time-format";
import { cn } from "@/lib/utils";

function StorageRow({
  id,
  label,
  usage
}: {
  id: string;
  label: string;
  usage: { usedBytes: number; quotaBytes: number };
}) {
  const percent = storagePercent(usage.usedBytes, usage.quotaBytes);
  const line = storageLine(usage.usedBytes, usage.quotaBytes);
  return (
    <div data-testid={id}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span id={id} className="font-medium">
          {label}
        </span>
        <span className="text-muted">{line}</span>
      </div>
      <div
        role="progressbar"
        aria-labelledby={id}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        aria-valuetext={line}
        className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.08]"
      >
        <div
          className={cn(
            "h-full rounded-full",
            storageNearlyFull(usage.usedBytes, usage.quotaBytes) ? "bg-warning" : "bg-primary"
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

export default async function DataSettingsPage() {
  const principal = await requirePrincipal();
  const [documents, gallery, archived] = await Promise.all([
    attachmentService.usage(principal),
    galleryService.usage(principal),
    vehicleDeletionService.archivedVehicles(principal)
  ]);
  return (
    <SettingsSectionPage current="data" role={principal.role}>
      <div className="space-y-4">
        <Card aria-labelledby="storage-heading">
          <CardHeader className="pb-3">
            <h2 id="storage-heading" className="text-lg font-semibold">
              Storage
            </h2>
          </CardHeader>
          <CardContent className="space-y-4">
            <StorageRow id="storage-documents" label="Documents" usage={documents} />
            <StorageRow id="storage-gallery" label="Gallery photos" usage={gallery} />
            <p className="text-sm text-muted">Limits apply to all your vehicles together.</p>
          </CardContent>
        </Card>
        <Card aria-labelledby="export-heading">
          <CardHeader className="pb-3">
            <div>
              <h2 id="export-heading" className="text-lg font-semibold">
                Download all my data
              </h2>
              <p className="mt-1 text-sm text-muted">
                One ZIP with every record as JSON, CSV files for expenses, fuel and service history,
                and all your documents and photos.
              </p>
            </div>
          </CardHeader>
          <CardContent>
            <ExportDownload />
          </CardContent>
        </Card>
        <Card aria-labelledby="delete-vehicle-heading">
          <CardHeader className="pb-3">
            <div>
              <h2 id="delete-vehicle-heading" className="text-lg font-semibold">
                Delete a vehicle permanently
              </h2>
              <p className="mt-1 text-sm text-muted">
                Only archived vehicles can be deleted. This removes the vehicle with all its
                records, expenses, documents and photos. It can&apos;t be undone.
              </p>
            </div>
          </CardHeader>
          <CardContent>
            <DeleteVehicles
              vehicles={archived.map((vehicle) => ({
                id: vehicle.id,
                model: vehicle.model,
                vin: vehicle.vin,
                archivedOn: formatCalendarDay(vehicle.archivedAt),
                image: vehicle.image
                  ? {
                      src: vehicleImageUrl(vehicle.id, vehicle.image.attachmentId),
                      source: vehicle.image.source
                    }
                  : null,
                bmwLinked: vehicle.bmwLinked,
                counts: vehicle.counts
              }))}
            />
          </CardContent>
        </Card>
      </div>
    </SettingsSectionPage>
  );
}
