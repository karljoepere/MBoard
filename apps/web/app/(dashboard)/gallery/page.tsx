import { Images } from "lucide-react";

import { PlaceholderPage } from "@/components/placeholder-page";

export default function GalleryPage() {
  return (
    <PlaceholderPage
      title="Gallery"
      description="Private optimized photos, albums, and allowlisted external video links."
      icon={Images}
      milestone="Milestone 10b"
      planned={[
        "Optimized photos with metadata removal and quota checks",
        "Albums reference existing assets rather than copying files",
        "YouTube and Vimeo links only; no direct video uploads"
      ]}
    />
  );
}
