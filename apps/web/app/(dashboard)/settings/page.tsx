import { AccountPanel } from "@/components/settings/account-panel";
import { SettingsIndexPage } from "@/components/settings/settings-shell";
import { requirePrincipal } from "@/lib/server/session";
import {
  attachmentService,
  galleryService,
  overviewService,
  vehicleService
} from "@/lib/server/services";
import {
  ACCOUNT_SUBTITLE,
  ADMINISTRATION_SUBTITLE,
  bmwSubtitle,
  garageSubtitle,
  roleLabel,
  storageSubtitle
} from "@/lib/settings-presentation";

export default async function SettingsPage() {
  const principal = await requirePrincipal();
  const [vehicles, overview, documents, gallery] = await Promise.all([
    vehicleService.list(principal),
    overviewService.selected(principal),
    attachmentService.usage(principal),
    galleryService.usage(principal)
  ]);
  return (
    <SettingsIndexPage
      role={principal.role}
      subtitles={{
        account: ACCOUNT_SUBTITLE,
        garage: garageSubtitle(vehicles.length),
        bmw: bmwSubtitle(overview.kind === "empty" ? null : overview.health),
        data: storageSubtitle(documents.usedBytes + gallery.usedBytes),
        admin: ADMINISTRATION_SUBTITLE
      }}
    >
      <AccountPanel email={principal.email} role={roleLabel(principal.role)} />
    </SettingsIndexPage>
  );
}
