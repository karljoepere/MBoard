import type { Metadata, Viewport } from "next";

import { HydrationMarker } from "@/components/hydration-marker";

import "./globals.css";

export const metadata: Metadata = {
  description: "Private BMW M ownership dashboard",
  title: {
    default: "MBoard",
    template: "%s · MBoard"
  }
};

export const viewport: Viewport = {
  colorScheme: "dark",
  themeColor: "#0D0F13",
  viewportFit: "cover"
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="dark">
      <body>
        {children}
        <HydrationMarker />
      </body>
    </html>
  );
}
