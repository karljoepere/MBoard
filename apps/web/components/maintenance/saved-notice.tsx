"use client";

import Link from "next/link";

import { Button } from "@/components/ui/button";

export type SavedFollowUp = { href: string; label: string };

/** The History detail of a newly recorded event, scrolled to its attachments. */
export function addInvoiceFollowUp(eventId: string): SavedFollowUp {
  return {
    href: `/history?entry=${encodeURIComponent(`event:${eventId}`)}#attachments`,
    label: "Add invoice"
  };
}

/**
 * A visible, dismissible confirmation after saving, with one follow-up action (for example
 * "Add invoice" after logging maintenance). It sits above the phone bottom navigation.
 */
export function SavedNotice({
  message,
  followUp,
  onDismiss
}: {
  message: string;
  followUp: SavedFollowUp;
  onDismiss: () => void;
}) {
  return (
    <div
      role="status"
      data-testid="saved-notice"
      className="fixed inset-x-4 bottom-24 z-40 rounded-2xl border border-border bg-surface p-4 shadow-lg md:inset-x-auto md:bottom-6 md:right-6 md:w-80"
    >
      <p className="text-sm font-medium">{message}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Link
          href={followUp.href}
          onClick={onDismiss}
          className="inline-flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {followUp.label}
        </Link>
        <Button type="button" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}
