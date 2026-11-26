import { Wrench } from "lucide-react";

import { PlaceholderPage } from "@/components/placeholder-page";

export default function MaintenancePage() {
  return (
    <PlaceholderPage
      title="Maintenance"
      description="Custom service intervals, action items, confirmed work, and BMW CBS information."
      icon={Wrench}
      milestone="Milestone 5"
      planned={[
        "Distance and calendar intervals with honest unknown states",
        "Multi-item maintenance records linked to one canonical event",
        "Action Items and separately sourced BMW CBS information"
      ]}
    />
  );
}
