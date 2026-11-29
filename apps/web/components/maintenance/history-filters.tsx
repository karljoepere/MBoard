"use client";

import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { historyFiltersLabel } from "@/lib/maintenance-presentation";
import { cn } from "@/lib/utils";

/** Matches Tailwind's `lg` breakpoint, where the filter row is always shown. */
const DESKTOP_QUERY = "(min-width: 1024px)";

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
 * The History filter form. From the desktop breakpoint (1024 px) it is the unchanged, always
 * visible filter row. Below it the form is collapsed behind a "Filters (n)" disclosure button that
 * reports the number of active filters. Opening moves focus to the first field; Escape inside the
 * open form collapses it and returns focus to the button. Filtering stays a plain GET form, so the
 * URL handling is unchanged.
 */
export function HistoryFilters({
  activeCount,
  hidden,
  children
}: {
  activeCount: number;
  /** Hidden below the desktop breakpoint while an entry's detail is shown. */
  hidden: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const toggled = useRef(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const formId = useId();
  // Until hydration a click could not open the form, so the toggle is not yet operable.
  const hydrated = useHydrated();

  useEffect(() => {
    if (!toggled.current || !open) return;
    toggled.current = false;
    formRef.current?.querySelector<HTMLElement>("select, input, button")?.focus();
  }, [open]);

  return (
    <div className={cn("mb-4", hidden && "max-lg:hidden")}>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={formId}
        disabled={!hydrated}
        onClick={() => {
          toggled.current = true;
          setOpen((current) => !current);
        }}
        className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed lg:hidden"
      >
        <SlidersHorizontal className="size-4 text-accent" aria-hidden="true" />
        {historyFiltersLabel(activeCount)}
        <ChevronDown
          className={cn("ml-auto size-4 text-muted transition-transform", open && "rotate-180")}
          aria-hidden="true"
        />
      </button>
      <form
        ref={formRef}
        id={formId}
        method="get"
        action="/history"
        aria-label="History filters"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !open || window.matchMedia(DESKTOP_QUERY).matches) return;
          event.preventDefault();
          setOpen(false);
          buttonRef.current?.focus();
        }}
        className={cn(
          "grid gap-3 rounded-2xl border border-border p-3 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))_auto]",
          open ? "max-lg:mt-2" : "max-lg:hidden"
        )}
      >
        {children}
      </form>
    </div>
  );
}
