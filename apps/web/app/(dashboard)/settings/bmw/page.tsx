import { BmwCarDataSettings } from "@/components/bmw-cardata-settings";
import { SettingsSectionPage } from "@/components/settings/settings-shell";
import { mockBmwConnectionAllowed, personalBmwAccessAllowed } from "@/lib/server/bmw-gate";
import { requirePrincipal } from "@/lib/server/session";
import { bmwService, vehicleService } from "@/lib/server/services";

export default async function BmwSettingsPage() {
  const principal = await requirePrincipal();
  const [vehicles, connections] = await Promise.all([
    vehicleService.list(principal),
    bmwService.list(principal)
  ]);
  return (
    <SettingsSectionPage current="bmw" role={principal.role}>
      <BmwCarDataSettings
        connections={connections.map((connection) => ({
          ...connection,
          lastSuccessfulSyncAt: connection.lastSuccessfulSyncAt?.toISOString() ?? null,
          lastMeasurementAt: connection.lastMeasurementAt?.toISOString() ?? null
        }))}
        vehicles={vehicles.map(({ id, model, vin }) => ({ id, model, vin }))}
        personalAllowed={personalBmwAccessAllowed(principal)}
        mockAllowed={mockBmwConnectionAllowed()}
      />
    </SettingsSectionPage>
  );
}
