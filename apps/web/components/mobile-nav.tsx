"use client";

import { Menu, Plus } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { navigationIcons } from "@/components/icon-map";
import { QuickActions } from "@/components/quick-actions";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger
} from "@/components/ui/sheet";
import { isNavigationItemActive, moreMobileItems, persistentMobileItems } from "@/lib/navigation";
import { cn } from "@/lib/utils";

function MobileLink({ href, icon, label }: (typeof persistentMobileItems)[number]) {
  const pathname = usePathname();
  const Icon = navigationIcons[icon];
  const active = isNavigationItemActive(pathname, href);

  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-h-14 min-w-14 flex-1 flex-col items-center justify-center gap-1 rounded-lg text-[10px] font-medium text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active && "text-accent"
      )}
    >
      <Icon className="size-5" aria-hidden="true" />
      <span>{label}</span>
    </Link>
  );
}

export function MobileNav() {
  const [overview, maintenance, history] = persistentMobileItems;

  if (!overview || !maintenance || !history) {
    return null;
  }

  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-sidebar/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden"
      aria-label="Mobile navigation"
    >
      <div className="mx-auto flex h-16 max-w-lg items-center px-2">
        <MobileLink {...overview} />
        <MobileLink {...maintenance} />
        <Sheet>
          <SheetTrigger asChild>
            <button
              className="mx-1 inline-flex size-14 shrink-0 -translate-y-3 items-center justify-center rounded-full bg-primary text-white shadow-[0_12px_32px_rgba(40,85,169,0.45)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label="Open quick actions"
              type="button"
            >
              <Plus className="size-7" aria-hidden="true" />
            </button>
          </SheetTrigger>
          <SheetContent>
            <SheetTitle>Quick actions</SheetTitle>
            <SheetDescription>
              These workflows are listed for orientation and unlock in their approved milestones.
            </SheetDescription>
            <div className="mt-5">
              <QuickActions compact />
            </div>
          </SheetContent>
        </Sheet>
        <MobileLink {...history} />
        <Sheet>
          <SheetTrigger asChild>
            <button
              className="flex min-h-14 min-w-14 flex-1 flex-col items-center justify-center gap-1 rounded-lg text-[10px] font-medium text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              type="button"
              aria-label="Open more navigation"
            >
              <Menu className="size-5" aria-hidden="true" />
              <span>More</span>
            </button>
          </SheetTrigger>
          <SheetContent>
            <SheetTitle>More</SheetTitle>
            <SheetDescription>All remaining MBoard sections.</SheetDescription>
            <div className="mt-5 grid gap-1">
              {moreMobileItems.map((item) => {
                const Icon = navigationIcons[item.icon];
                return (
                  <SheetClose key={item.href} asChild>
                    <Link
                      href={item.href}
                      className="flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm font-medium text-foreground hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Icon className="size-5 text-accent" aria-hidden="true" />
                      {item.label}
                    </Link>
                  </SheetClose>
                );
              })}
            </div>
          </SheetContent>
        </Sheet>
      </div>
    </nav>
  );
}
