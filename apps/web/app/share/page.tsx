import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { GuestPage } from "@/components/share/guest-page";
import { guestCookieSecret, lookupGuestLink } from "@/lib/server/guest-access";
import { guestViews } from "@/lib/server/services";

export const metadata: Metadata = {
  title: "Shared car",
  description: "A read-only view from MBoard",
  referrer: "no-referrer",
  robots: { index: false, follow: false }
};

/**
 * The guest page. The link is resolved again on every request, so revoking it works at once. A
 * page can't answer 429, so a client with too many failed lookups also gets the neutral 404.
 */
export default async function SharePage() {
  const requestHeaders = await headers();
  const lookup = await lookupGuestLink(guestCookieSecret(requestHeaders), requestHeaders);
  if (lookup.kind !== "valid") notFound();
  const view = await guestViews.view(lookup.link);
  if (!view) notFound();
  await guestViews.recordView(lookup.link, { opened: false });
  return <GuestPage view={view} />;
}
