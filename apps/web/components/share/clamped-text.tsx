"use client";

import { useEffect, useId, useRef, useState } from "react";

/**
 * The owner's free text clamped to two lines (M11b follow-up). Only when it actually overflows,
 * measured on the clamped element and again whenever its size changes, a "More" button expands
 * it in place and becomes "Less", so no text is ever out of reach.
 */
export function ClampedText({ children, className }: { children: string; className?: string }) {
  const id = useId();
  const text = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useEffect(() => {
    const element = text.current;
    // Expanded text can't be measured against the clamp; the button stays until it's collapsed.
    if (!element || expanded) return;
    // A ResizeObserver reports once when it starts observing, then on every size change.
    const observer = new ResizeObserver(() =>
      setOverflows(element.scrollHeight > element.clientHeight)
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, children]);

  return (
    <div className={className}>
      <p
        ref={text}
        id={id}
        className={`whitespace-pre-line break-words text-sm text-muted ${expanded ? "" : "line-clamp-2"}`}
        data-testid="clamped-text"
      >
        {children}
      </p>
      {overflows || expanded ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          className="inline-flex min-h-11 items-center rounded text-sm font-semibold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Less" : "More"}
        </button>
      ) : null}
    </div>
  );
}
