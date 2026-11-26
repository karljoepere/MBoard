import { Settings } from "lucide-react";

import { PlaceholderPage } from "@/components/placeholder-page";

export default function SettingsPage() {
  return (
    <PlaceholderPage
      title="Settings"
      description="Account, garage, connection, notification, privacy, storage, and export controls."
      icon={Settings}
      milestone="Milestone 11"
      planned={[
        "Server-enforced account, vehicle, and preference settings",
        "Scoped expiring sharing and explicit sensitive-data grants",
        "Separate photo and document storage reporting"
      ]}
    />
  );
}
