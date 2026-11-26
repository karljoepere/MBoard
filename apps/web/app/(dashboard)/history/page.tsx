import { Clock3 } from "lucide-react";

import { PlaceholderPage } from "@/components/placeholder-page";

export default function HistoryPage() {
  return (
    <PlaceholderPage
      title="History"
      description="A canonical timeline of maintenance, repairs, expenses, documents, and key events."
      icon={Clock3}
      milestone="Milestone 5"
      planned={[
        "Timeline and selected-record detail layouts",
        "Recorded and estimated expenses kept separate",
        "Attachments linked once and reused by authorized reference"
      ]}
    />
  );
}
