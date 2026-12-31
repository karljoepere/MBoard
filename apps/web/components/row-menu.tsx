"use client";

import { MoreHorizontal } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { focusPath, returnFocus } from "@/lib/client/return-focus";
import { cn } from "@/lib/utils";

export type RowMenuItem = { label: string; destructive?: boolean; onSelect: () => void };

/** A row's menu button; null when the row is gone. */
export function rowMenuButton(menuKey: string): HTMLButtonElement | null {
  return document.querySelector(`[data-row-menu="${CSS.escape(menuKey)}"]`);
}

/**
 * Puts the focus on a row's menu button, for example after the dialog that its menu opened, and on
 * the list's heading when the row leaves the list after that. False when the row is already gone.
 */
export function focusRowMenu(menuKey: string): boolean {
  const trigger = rowMenuButton(menuKey);
  returnFocus(focusPath(trigger));
  return trigger !== null;
}

/**
 * Whether a point is free: inside the window and not under the phone's navigation or anything else
 * that lies over the menu.
 */
function reachable(menu: HTMLElement, x: number, y: number): boolean {
  return menu.contains(document.elementFromPoint(x, y));
}

/**
 * The three-dot menu at the end of a list row (option codes, the odometer history). Arrow keys move
 * between the entries; Escape closes it and returns the focus to the button.
 */
export function RowMenu({
  menuKey,
  accessibleName,
  menuLabel,
  items
}: {
  /** Unique on the page; `rowMenuButton` finds the button by it. */
  menuKey: string;
  /** Says which row it is: "Actions for option 0210". */
  accessibleName: string;
  menuLabel: string;
  items: readonly RowMenuItem[];
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const entries = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    const element = menu.current;
    const button = trigger.current;
    if (element && button) {
      // Above the button when it would be cut off below, for example in the page's last row.
      const box = element.getBoundingClientRect();
      const roomAbove = button.getBoundingClientRect().top - box.height;
      if (!reachable(element, box.left + box.width / 2, box.bottom - 4) && roomAbove > 0)
        element.dataset.side = "top";
    }
    entries.current[0]?.focus();
    const onPointer = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  return (
    <div ref={container} className="relative shrink-0">
      <button
        ref={trigger}
        type="button"
        className="grid size-11 place-items-center rounded-xl text-muted hover:bg-white/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={accessibleName}
        data-row-menu={menuKey}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <MoreHorizontal className="size-4" aria-hidden="true" />
      </button>
      {open ? (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label={menuLabel}
          className="absolute right-0 top-full z-20 mt-1 grid min-w-36 gap-0.5 rounded-xl border border-border bg-surface-raised p-1 shadow-lg data-[side=top]:bottom-full data-[side=top]:top-auto data-[side=top]:mb-1 data-[side=top]:mt-0"
          onKeyDown={(event) => {
            const buttons = entries.current.filter((entry): entry is HTMLButtonElement => !!entry);
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            if (event.key === "Escape") {
              event.preventDefault();
              setOpen(false);
              trigger.current?.focus();
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              buttons[(index + step + buttons.length) % buttons.length]?.focus();
            } else if (event.key === "Tab") {
              setOpen(false);
            }
          }}
        >
          {items.map(({ label, destructive, onSelect }, index) => (
            <button
              key={label}
              ref={(element) => {
                entries.current[index] = element;
              }}
              type="button"
              role="menuitem"
              className={cn(
                "flex min-h-11 items-center rounded-lg px-3 text-left text-sm hover:bg-white/[0.06] focus-visible:bg-white/[0.06] focus-visible:outline-none",
                destructive && "text-danger"
              )}
              onClick={() => {
                setOpen(false);
                onSelect();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
