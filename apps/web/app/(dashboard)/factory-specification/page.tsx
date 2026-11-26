import { FileSliders } from "lucide-react";

import { PlaceholderPage } from "@/components/placeholder-page";

export default function FactorySpecificationPage() {
  return (
    <PlaceholderPage
      title="Factory Specification"
      description="Verified original vehicle data, option codes, and a private build sheet."
      icon={FileSliders}
      milestone="Milestone 10"
      planned={[
        "Factory identity kept separate from current modifications",
        "Searchable option codes with source provenance",
        "Unknown values remain unknown until the source is verified"
      ]}
    />
  );
}
