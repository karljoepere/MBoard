import type { MetadataRoute } from "next";

/** PWA basics (M11a): installable, with no service worker and no offline caching (ADR-024). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "MBoard",
    short_name: "MBoard",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#0d0f13",
    theme_color: "#0d0f13",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
    ]
  };
}
