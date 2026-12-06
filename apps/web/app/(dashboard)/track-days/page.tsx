import { Flag } from "lucide-react";

import { PlaceholderPage } from "@/components/placeholder-page";

export default function TrackDaysPage() {
  return (
    <PlaceholderPage
      title="Track Days"
      description="A private event log for circuits, setups, costs, notes, and optional user-supplied times."
      icon={Flag}
      milestone="a separate later milestone"
      planned={[
        "Circuit and layout-aware event records",
        "Optional setup snapshots, lap times, and reports",
        "No GPS, live timing, or generated circuit geometry"
      ]}
    />
  );
}
