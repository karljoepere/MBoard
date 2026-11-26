import { Layers3 } from "lucide-react";

import { PlaceholderPage } from "@/components/placeholder-page";

export default function ModificationsPage() {
  return (
    <PlaceholderPage
      title="Modifications"
      description="Installed, planned, removed, and replaced parts with flexible verified details."
      icon={Layers3}
      milestone="Milestone 9"
      planned={[
        "Structured common fields plus optional custom fields",
        "Install, removal, and replacement history",
        "Costs and events linked once without invented performance data"
      ]}
    />
  );
}
