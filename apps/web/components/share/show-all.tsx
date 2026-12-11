"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

/** A list that shows its first entries and the rest with one press; all of it is on the page. */
export function ShowAll({
  items,
  initial,
  className
}: {
  items: ReactNode[];
  initial: number;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLOListElement>(null);

  // The button disappears, so the keyboard goes on from the first entry it revealed.
  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(`[data-entry="${initial}"]`)?.focus();
  }, [open, initial]);

  return (
    <>
      <ol ref={list} className={className}>
        {items.map((item, index) => (
          <li key={index} data-entry={index} tabIndex={-1} hidden={!open && index >= initial}>
            {item}
          </li>
        ))}
      </ol>
      {!open && items.length > initial ? (
        <Button type="button" variant="outline" className="mt-4" onClick={() => setOpen(true)}>
          Show all {items.length}
        </Button>
      ) : null}
    </>
  );
}
