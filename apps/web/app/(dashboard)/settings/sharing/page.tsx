import { guestLinkIncludes } from "@mboard/domain";

import { SettingsSectionPage } from "@/components/settings/settings-shell";
import { SharingManager } from "@/components/settings/sharing-manager";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { photoCountLabel } from "@/lib/gallery-presentation";
import { requirePrincipal } from "@/lib/server/session";
import { galleryService, guestLinkService, vehicleService } from "@/lib/server/services";
import { guestLinkStatusText, guestLinkViewsText } from "@/lib/share-presentation";

export default async function SharingSettingsPage() {
  const principal = await requirePrincipal();
  const [links, vehicles] = await Promise.all([
    guestLinkService.list(principal),
    vehicleService.list(principal)
  ]);
  const shareable = await Promise.all(
    vehicles.map(async ({ id, model }) => ({
      id,
      model,
      albums: ((await galleryService.albums(principal, id)) ?? []).map((album) => ({
        id: album.id,
        name: album.name,
        photoCount: photoCountLabel(album.photoCount)
      }))
    }))
  );
  const now = new Date();
  const severalVehicles =
    new Set([...vehicles.map(({ id }) => id), ...links.map(({ vehicleId }) => vehicleId)]).size > 1;
  return (
    <SettingsSectionPage current="sharing" role={principal.role}>
      <Card aria-labelledby="share-links-heading">
        <CardHeader className="pb-3">
          <div>
            <h2 id="share-links-heading" className="text-lg font-semibold">
              Share links
            </h2>
            <p className="mt-1 text-sm text-muted">
              Anyone with a link can see what you included in it, without signing in, until it
              expires or you revoke it. To change what someone sees, create a new link.
            </p>
          </div>
        </CardHeader>
        <CardContent>
          <SharingManager
            vehicles={shareable}
            links={links.map((link) => ({
              id: link.id,
              name: link.name,
              vehicleModel: severalVehicles ? link.vehicleModel : null,
              status: link.status,
              statusText: guestLinkStatusText(link.status, link.expiresAt),
              includes: guestLinkIncludes(link.scope, link.albumCount),
              views: guestLinkViewsText(link, now)
            }))}
          />
        </CardContent>
      </Card>
    </SettingsSectionPage>
  );
}
