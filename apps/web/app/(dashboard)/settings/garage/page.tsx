import { GarageManager } from "@/components/garage-manager";
import { SettingsSectionPage } from "@/components/settings/settings-shell";
import { vehicleImageUrl } from "@/lib/server/factory-routes";
import { requirePrincipal } from "@/lib/server/session";
import { factorySpecificationService, vehicleService } from "@/lib/server/services";

export default async function GarageSettingsPage() {
  const principal = await requirePrincipal();
  const [vehicles, selected, vinLocked] = await Promise.all([
    vehicleService.list(principal, true),
    vehicleService.selected(principal),
    vehicleService.vinLockedVehicleIds(principal)
  ]);
  const details = await Promise.all(
    vehicles.map(async (vehicle) => {
      const [readings, factory] = await Promise.all([
        vehicleService.odometerHistory(principal, vehicle.id),
        factorySpecificationService.overviewExtras(principal, vehicle.id)
      ]);
      return {
        id: vehicle.id,
        readings,
        imageSrc: factory?.imageAttachmentId
          ? vehicleImageUrl(vehicle.id, factory.imageAttachmentId)
          : null
      };
    })
  );
  const readingMap = Object.fromEntries(
    details.map(({ id, readings }) => [
      id,
      readings.map((reading) => ({
        id: reading.id,
        km: reading.km,
        measuredAt: reading.measuredAt.toISOString(),
        provenance: reading.provenance,
        reviewStatus: reading.reviewStatus,
        rejectedAt: reading.rejectedAt?.toISOString() ?? null
      }))
    ])
  );
  const images = new Map(details.map(({ id, imageSrc }) => [id, imageSrc]));
  const vehicleData = vehicles.map((vehicle) => ({
    ...vehicle,
    archivedAt: vehicle.archivedAt?.toISOString() ?? null,
    // Presentation only: the garage update re-checks the lock and answers 409 vin_locked.
    vinLocked: vinLocked.has(vehicle.id),
    imageSrc: images.get(vehicle.id) ?? null,
    createdAt: vehicle.createdAt.toISOString(),
    updatedAt: vehicle.updatedAt.toISOString()
  }));
  return (
    <SettingsSectionPage current="garage" role={principal.role}>
      <section aria-labelledby="garage-heading">
        <h2 id="garage-heading" className="sr-only">
          Vehicles
        </h2>
        <GarageManager
          vehicles={vehicleData}
          selectedId={selected?.id ?? null}
          readings={readingMap}
        />
      </section>
    </SettingsSectionPage>
  );
}
