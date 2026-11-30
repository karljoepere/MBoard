"use client";

import { ChevronDown } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * A collapsed "More details" area for rarely needed record fields (M5c: approximate dates and
 * values, coverage, previous-owner work). It starts open when any of its fields is already set,
 * so a set value is never hidden. A plain disclosure: `aria-expanded`/`aria-controls`, Enter and
 * Space on the native button.
 */
export function MoreDetails({
  initiallyOpen,
  summary,
  children
}: {
  initiallyOpen: boolean;
  /** Short text shown next to the toggle while collapsed, for example "Approximate date". */
  summary?: string | null;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const contentId = useId();
  return (
    <div className="rounded-xl border border-border">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => setOpen((current) => !current)}
        className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 text-left text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        More details
        {!open && summary ? (
          <span className="min-w-0 truncate text-xs font-normal text-muted">· {summary}</span>
        ) : null}
        <ChevronDown
          className={cn(
            "ml-auto size-4 shrink-0 text-muted transition-transform",
            open && "rotate-180"
          )}
          aria-hidden="true"
        />
      </button>
      <div id={contentId} hidden={!open} className="space-y-3 border-t border-border p-3">
        {children}
      </div>
    </div>
  );
}

/** A labelled checkbox row with an optional hint, used inside "More details". */
export function DetailCheckbox({
  label,
  hint,
  checked,
  disabled,
  onChange,
  name
}: {
  label: string;
  hint?: string | null;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  name?: string;
}) {
  const hintId = useId();
  return (
    <div>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4"
          name={name}
          checked={checked}
          disabled={disabled}
          aria-describedby={hint ? hintId : undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
        {label}
      </label>
      {hint ? (
        <p id={hintId} className="-mt-1 pl-6 text-xs text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
