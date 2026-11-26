import { Disc3 } from "lucide-react";

import { PlaceholderPage } from "@/components/placeholder-page";

export default function WheelsTiresPage() {
  return (
    <PlaceholderPage
      title="Wheels & Tires"
      description="Full tire sets, switch history, and mileage with explicit coverage."
      icon={Disc3}
      milestone="Milestone 6"
      planned={[
        "Unlimited full sets with one active set per vehicle",
        "Transactional switches using confirmed date and odometer",
        "Known mileage subtotal when a baseline is missing"
      ]}
    />
  );
}
