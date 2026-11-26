import { Fuel } from "lucide-react";

import { PlaceholderPage } from "@/components/placeholder-page";

export default function FuelConsumptionPage() {
  return (
    <PlaceholderPage
      title="Fuel & Consumption"
      description="Manual refuels, reviewable candidates, coverage-aware consumption, and dated fuel prices."
      icon={Fuel}
      milestone="Milestone 7"
      planned={[
        "Fast manual refuel records remain authoritative",
        "Candidate review without silent merging or duplication",
        "Full-to-full statistics only when coverage is sufficient"
      ]}
    />
  );
}
