"use client";

import { useCallback, useEffect, useRef } from "react";

/*
 * Where the keyboard goes after a dialog closes (v0.20.1). Radix gives the focus back only to its
 * own `Dialog.Trigger`; MBoard's dialogs are opened by plain buttons, and an action often removes
 * that button. One rule for all of them: back to the button, and when it is gone (or disabled), to
 * the heading of the list or section it was in.
 */

/** An element and everything around it, nearest first. Still known after the element is removed. */
export function focusPath(element: Element | null): Element[] {
  const path: Element[] = [];
  for (let next = element; next; next = next.parentElement) path.push(next);
  return path;
}

function shown(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.getClientRects().length > 0;
}

/** The heading that names an element: its label, or the first heading of a section. */
function headingOf(element: Element): HTMLElement | null {
  const label = element.getAttribute("aria-labelledby")?.split(" ")[0];
  const labelled = label ? document.getElementById(label) : null;
  if (shown(labelled)) return labelled;
  if (!element.matches("section, details, main")) return null;
  const first = element.querySelector("summary, h1, h2, h3, h4, h5, h6");
  return shown(first) ? first : null;
}

function focusHeading(heading: HTMLElement) {
  if (heading.tabIndex < 0 && !heading.hasAttribute("tabindex")) {
    // Focusable for this one time only, and without a ring, as every heading MBoard focuses.
    heading.tabIndex = -1;
    heading.style.outline = "none";
    heading.addEventListener(
      "blur",
      () => {
        heading.removeAttribute("tabindex");
        heading.style.removeProperty("outline");
      },
      { once: true }
    );
  }
  heading.focus();
}

/** The nearest heading that still exists, unless the focus has moved on to something else. */
function focusNearestHeading(path: readonly Element[]) {
  const active = document.activeElement;
  if (active && !path.includes(active)) return;
  // The dialog around the button has closed too: that one returns the focus itself.
  if (path.some((step) => !step.isConnected && step.matches("[role=dialog], [role=alertdialog]")))
    return;
  const main = document.querySelector("main");
  for (const step of [...path.slice(1), ...(main ? [main] : [])]) {
    const heading = step.isConnected ? headingOf(step) : null;
    if (heading) return focusHeading(heading);
  }
}

/**
 * Focuses the first element of the path. The page often refreshes just after the dialog has closed
 * and takes the button away then, so it is watched for as long as it has the focus.
 */
export function returnFocus(path: readonly Element[]) {
  const [button] = path;
  if (!(button instanceof HTMLElement) || button === document.body) return;
  button.focus();
  if (document.activeElement !== button) return focusNearestHeading(path);

  const gone = () => !button.isConnected || button.matches(":disabled");
  const stop = () => {
    observer.disconnect();
    button.removeEventListener("blur", onBlur);
  };
  const observer = new MutationObserver(() => {
    if (!gone()) return;
    stop();
    focusNearestHeading(path);
  });
  // A button that is removed or disabled can lose the focus first; the observer handles that.
  const onBlur = () =>
    queueMicrotask(() => {
      if (!gone() && document.activeElement !== button) stop();
    });
  button.addEventListener("blur", onBlur);
  observer.observe(document.body, {
    attributeFilter: ["disabled"],
    childList: true,
    subtree: true
  });
}

/**
 * For a dialog opened by a plain button: `trigger` goes on the button, `onCloseAutoFocus` on the
 * dialog. The button's place is noted when the dialog opens, because it can be gone before the
 * dialog has closed.
 */
export function useReturnFocus<T extends HTMLElement = HTMLButtonElement>(open: boolean) {
  const trigger = useRef<T>(null);
  const path = useRef<Element[]>([]);
  useEffect(() => {
    if (open) path.current = focusPath(trigger.current);
  }, [open]);
  const onCloseAutoFocus = useCallback((event: Event) => {
    event.preventDefault();
    returnFocus(trigger.current?.isConnected ? focusPath(trigger.current) : path.current);
  }, []);
  return { trigger, onCloseAutoFocus };
}
