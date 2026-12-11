import { Images } from "lucide-react";
import Link from "next/link";
import { z } from "zod";

import { GalleryBrowser, type GalleryData } from "@/components/gallery/gallery-browser";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { galleryAlbumView, galleryPhotoView, galleryUsageView } from "@/lib/server/gallery-http";
import { requirePrincipal } from "@/lib/server/session";
import { galleryService, vehicleService } from "@/lib/server/services";

const DESCRIPTION = "Photos of your car, in albums.";

function uuidParam(value: string | string[] | undefined): string | null {
  return typeof value === "string" && z.uuid().safeParse(value).success ? value : null;
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageHeader title="Gallery" description={DESCRIPTION} icon={Images} />
      <Card>
        <CardContent className="space-y-3 p-5 text-sm">{children}</CardContent>
      </Card>
    </>
  );
}

export default async function GalleryPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const principal = await requirePrincipal();
  const params = await searchParams;
  const vehicle = await vehicleService.selected(principal);
  if (!vehicle)
    return (
      <Notice>
        <p>
          Add or select a vehicle in{" "}
          <Link className="text-accent underline" href="/settings/garage">
            Settings
          </Link>{" "}
          to keep its photos.
        </p>
      </Notice>
    );

  const albumId = uuidParam(params.album);
  // A deep-linked photo (`?photo=`) loads the pages up to and including it.
  const photoId = uuidParam(params.photo);
  const openUpload = params.upload === "1";

  let data: GalleryData;
  if (albumId) {
    const [view, albums, usage] = await Promise.all([
      galleryService.albumView(principal, vehicle.id, albumId, photoId),
      galleryService.albums(principal, vehicle.id),
      galleryService.usage(principal)
    ]);
    if (!view || !albums)
      return (
        <Notice>
          <p className="font-medium">This album is not available.</p>
          <p className="text-muted">It may have been deleted, or it belongs to another vehicle.</p>
          <Link className="inline-block text-accent underline" href="/gallery">
            Back to Gallery
          </Link>
        </Notice>
      );
    data = {
      vehicleId: vehicle.id,
      album: galleryAlbumView(view.album),
      albums: albums.map(galleryAlbumView),
      usage: galleryUsageView(usage),
      photoCount: view.album.photoCount,
      photos: view.page.photos.map(galleryPhotoView),
      nextCursor: view.page.nextCursor,
      openUpload
    };
  } else {
    const overview = await galleryService.overview(principal, vehicle.id, photoId);
    if (!overview) return null;
    data = {
      vehicleId: vehicle.id,
      album: null,
      albums: overview.albums.map(galleryAlbumView),
      usage: galleryUsageView(overview.usage),
      photoCount: overview.photoCount,
      photos: overview.page.photos.map(galleryPhotoView),
      nextCursor: overview.page.nextCursor,
      openUpload
    };
  }

  return (
    <>
      <PageHeader title="Gallery" description={DESCRIPTION} icon={Images} />
      {/* One list per key: moving between all photos and an album starts a fresh browser. */}
      <GalleryBrowser key={albumId ?? "all"} data={data} />
    </>
  );
}
