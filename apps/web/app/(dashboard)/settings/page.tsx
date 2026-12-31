import { AccountPanel } from "@/components/settings/account-panel";
import { SettingsIndexPage } from "@/components/settings/settings-shell";
import { requirePrincipal } from "@/lib/server/session";
import { twoFactorStatus } from "@/lib/server/two-factor-status";
import {
  attachmentService,
  bmwService,
  galleryService,
  guestLinkService,
  reminderSettingsRepository,
  overviewService,
  vehicleService
} from "@/lib/server/services";
import {
  ACCOUNT_SUBTITLE,
  ADMINISTRATION_SUBTITLE,
  HELP_SUBTITLE,
  bmwSubtitle,
  garageSubtitle,
  roleLabel,
  sharingSubtitle,
  storageSubtitle
} from "@/lib/settings-presentation";

export default async function SettingsPage() {
  const principal = await requirePrincipal();
  const [vehicles, overview, documents, gallery, links, twoFactor, reminders, connections] =
    await Promise.all([
      vehicleService.list(principal),
      overviewService.selected(principal),
      attachmentService.usage(principal),
      galleryService.usage(principal),
      guestLinkService.list(principal),
      twoFactorStatus(principal.userId),
      reminderSettingsRepository.preferences(principal.userId),
      bmwService.list(principal)
    ]);
  return (
    <SettingsIndexPage
      role={principal.role}
      subtitles={{
        account: ACCOUNT_SUBTITLE,
        garage: garageSubtitle(vehicles.length),
        bmw: bmwSubtitle(overview.kind === "empty" ? null : overview.health),
        data: storageSubtitle(documents.usedBytes + gallery.usedBytes),
        sharing: sharingSubtitle(links.filter(({ status }) => status === "active").length),
        help: HELP_SUBTITLE,
        admin: ADMINISTRATION_SUBTITLE
      }}
    >
      <AccountPanel
        email={principal.email}
        role={roleLabel(principal.role)}
        twoFactor={twoFactor}
        reminders={reminders}
        hasBmwConnection={connections.length > 0}
      />
    </SettingsIndexPage>
  );
}
