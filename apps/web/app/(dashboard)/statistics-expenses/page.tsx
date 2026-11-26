import { ChartNoAxesCombined } from "lucide-react";

import { PlaceholderPage } from "@/components/placeholder-page";

export default function StatisticsExpensesPage() {
  return (
    <PlaceholderPage
      title="Statistics & Expenses"
      description="Coverage-aware mileage, activity, recorded costs, and optional ownership analysis."
      icon={ChartNoAxesCombined}
      milestone="Milestone 8"
      planned={[
        "A shared period selector across all statistics",
        "Unknown days kept distinct from confirmed zero driving",
        "Cost ratios use matching numerator and denominator periods"
      ]}
    />
  );
}
