"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * The History detail pane (M5d). From 1024 px it scrolls independently of the list, so selecting
 * another entry (a soft navigation that keeps this element) returns it to its top.
 */
export function HistoryDetailPane({
  selectedKey,
  className,
  children
}: {
  selectedKey: string | null;
  className?: string;
  children: ReactNode;
}) {
  const pane = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (pane.current) pane.current.scrollTop = 0;
  }, [selectedKey]);
  return (
    <section
      ref={pane}
      aria-label="Entry details"
      data-testid="history-detail-pane"
      className={cn(
        "min-w-0 rounded-2xl border border-border bg-surface/80 p-4 shadow-card sm:p-5",
        className
      )}
    >
      {children}
    </section>
  );
}
