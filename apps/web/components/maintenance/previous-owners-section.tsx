"use client";

import { ChevronDown, Users } from "lucide-react";
import Link from "next/link";
import { useId, useState, useSyncExternalStore } from "react";

import { cn } from "@/lib/utils";

export type PreviousOwnerRow = {
  key: string;
  href: string;
  date: string;
  km: string | null;
  performer: string | null;
  summary: string;
  coverage: string | null;
  active: boolean;
};

const noSubscription = () => () => {};

/** False during server rendering and hydration, true once the client has taken over. */
function useHydrated(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => true,
    () => false
  );
}

/**
 * Known jobs done by previous owners (M5c). They are history only: outside the main timeline, its
 * filters and the recorded costs. The section is a collapsed disclosure ("Previous owners · N
 * known jobs") at the bottom of History; each compact row opens the normal event detail. It
 * starts open when one of its events is selected.
 */
export function PreviousOwnersSection({
  heading,
  rows,
  defaultOpen
}: {
  heading: string;
  rows: PreviousOwnerRow[];
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const listId = useId();
  // Until hydration a click could not toggle the section, so the button is not yet operable.
  const hydrated = useHydrated();
  return (
    <section aria-label="Previous owners" data-testid="previous-owners">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        disabled={!hydrated}
        onClick={() => setOpen((current) => !current)}
        className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-border px-4 text-left text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed"
      >
        <Users className="size-4 shrink-0 text-accent" aria-hidden="true" />
        <span className="min-w-0 break-words">{heading}</span>
        <ChevronDown
          className={cn(
            "ml-auto size-4 shrink-0 text-muted transition-transform",
            open && "rotate-180"
          )}
          aria-hidden="true"
        />
      </button>
      <div id={listId} hidden={!open} className="mt-2">
        <p className="mb-2 text-xs text-muted">
          Work recorded before your ownership. It is not part of the timeline, the filters or the
          recorded costs.
        </p>
        <ol aria-label="Previous owners' jobs" className="space-y-1">
          {rows.map((row) => (
            <li key={row.key}>
              <Link
                href={row.href}
                aria-current={row.active ? "true" : undefined}
                data-testid="previous-owner-entry"
                className={cn(
                  "block min-w-0 rounded-xl border border-border px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  row.active && "border-accent"
                )}
              >
                <span className="block break-words text-xs text-muted">
                  {[row.date, row.km, row.performer].filter(Boolean).join(" · ")}
                </span>
                <span className="block break-words">{row.summary}</span>
                {row.coverage ? (
                  <span className="block text-xs text-muted">{row.coverage}</span>
                ) : null}
              </Link>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
