import { InvitationRepository } from "@mboard/db";

import { BmwCarDataSettings } from "@/components/bmw-cardata-settings";
import { GarageManager } from "@/components/garage-manager";
import { InvitationManager } from "@/components/invitation-manager";
import { PageHeader } from "@/components/page-header";
import { SessionManager } from "@/components/session-manager";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { database } from "@/lib/server/database";
import { personalBmwAccessAllowed } from "@/lib/server/bmw-gate";
import { requirePrincipal } from "@/lib/server/session";
import { bmwService, vehicleService } from "@/lib/server/services";

export default async function SettingsPage() {
  const principal = await requirePrincipal();
  const [vehicles, selected, connections, vinLocked] = await Promise.all([
    vehicleService.list(principal, true),
    vehicleService.selected(principal),
    bmwService.list(principal),
    vehicleService.vinLockedVehicleIds(principal)
  ]);
  const histories = await Promise.all(
    vehicles.map(
      async (vehicle) =>
        [vehicle.id, await vehicleService.odometerHistory(principal, vehicle.id)] as const
    )
  );
  const readingMap = Object.fromEntries(
    histories.map(([vehicleId, readings]) => [
      vehicleId,
      readings.map((reading) => ({
        id: reading.id,
        km: reading.km,
        measuredAt: reading.measuredAt.toISOString(),
        provenance: reading.provenance,
        reviewStatus: reading.reviewStatus
      }))
    ])
  );
  const vehicleData = vehicles.map((vehicle) => ({
    ...vehicle,
    archivedAt: vehicle.archivedAt?.toISOString() ?? null,
    // Presentation only: the garage update re-checks the lock and answers 409 vin_locked.
    vinLocked: vinLocked.has(vehicle.id),
    createdAt: vehicle.createdAt.toISOString(),
    updatedAt: vehicle.updatedAt.toISOString()
  }));
  const invitationData =
    principal.role === "administrator"
      ? (await new InvitationRepository(database.db).listForAdministration()).map((invitation) => ({
          ...invitation,
          expiresAt: invitation.expiresAt.toISOString(),
          revokedAt: invitation.revokedAt?.toISOString() ?? null,
          consumedAt: invitation.consumedAt?.toISOString() ?? null,
          createdAt: invitation.createdAt.toISOString()
        }))
      : [];

  return (
    <>
      <PageHeader
        title="Settings"
        description="Account, session, garage, odometer, invitation, and BMW connection controls."
      />
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <div>
              <h2 className="text-lg font-semibold">Account</h2>
              <p className="mt-1 text-sm text-muted">
                {principal.email} ·{" "}
                {principal.role === "administrator" ? "Administrator" : "Member"}
              </p>
            </div>
          </CardHeader>
          <CardContent>
            <h3 className="mb-3 font-semibold">Active sessions</h3>
            <SessionManager />
          </CardContent>
        </Card>
        <section aria-labelledby="garage-heading">
          <h2 id="garage-heading" className="mb-3 text-xl font-semibold">
            My Garage
          </h2>
          <GarageManager
            vehicles={vehicleData}
            selectedId={selected?.id ?? null}
            readings={readingMap}
          />
        </section>
        <BmwCarDataSettings
          connections={connections.map((connection) => ({
            ...connection,
            lastSuccessfulSyncAt: connection.lastSuccessfulSyncAt?.toISOString() ?? null,
            lastMeasurementAt: connection.lastMeasurementAt?.toISOString() ?? null
          }))}
          vehicles={vehicles
            .filter((vehicle) => vehicle.archivedAt === null)
            .map(({ id, model, vin }) => ({ id, model, vin }))}
          personalAllowed={personalBmwAccessAllowed(principal)}
        />
        {principal.role === "administrator" ? (
          <InvitationManager invitations={invitationData} />
        ) : null}
        <Card>
          <CardHeader>
            <div>
              <h2 className="text-lg font-semibold">Deferred settings</h2>
              <p className="mt-1 text-sm text-muted">
                Notifications, sharing, appearance, storage, exports, and deletion remain scoped to
                later milestones.
              </p>
            </div>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted">
              Personal BMW live connectivity remains disabled unless the exact owner allowlist and
              local server-only configuration are deliberately activated.
            </p>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
