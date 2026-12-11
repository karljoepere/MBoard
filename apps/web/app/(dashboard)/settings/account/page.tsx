import { AccountPanel } from "@/components/settings/account-panel";
import { SettingsSectionPage } from "@/components/settings/settings-shell";
import { requirePrincipal } from "@/lib/server/session";
import { roleLabel } from "@/lib/settings-presentation";

export default async function AccountSettingsPage() {
  const principal = await requirePrincipal();
  return (
    <SettingsSectionPage current="account" role={principal.role}>
      <AccountPanel email={principal.email} role={roleLabel(principal.role)} />
    </SettingsSectionPage>
  );
}
