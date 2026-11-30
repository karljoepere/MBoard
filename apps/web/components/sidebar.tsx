"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { BrandHomeLink } from "@/components/brand";
import { AccountStatus } from "@/components/account-status";
import { navigationIcons } from "@/components/icon-map";
import { isNavigationItemActive, navigationItems } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { VehicleSelector } from "@/components/vehicle-selector";

export function Sidebar({
  email,
  selectedId,
  vehicles
}: {
  email: string;
  selectedId: string | null;
  vehicles: Array<{ id: string; label: string }>;
}) {
  const pathname = usePathname();

  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-[232px] flex-col border-r border-border/70 bg-sidebar px-3 py-6 md:flex">
      <BrandHomeLink className="self-start px-3" />
      <div className="mt-5 px-3">
        <VehicleSelector vehicles={vehicles} selectedId={selectedId} />
      </div>
      <nav className="mt-8 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto" aria-label="Primary">
        {navigationItems.map((item, index) => {
          const Icon = navigationIcons[item.icon];
          const active = isNavigationItemActive(pathname, item.href);

          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "group flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium text-muted transition-colors hover:bg-white/[0.04] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                index === navigationItems.length - 1 && "mt-auto",
                active && "bg-primary/25 text-foreground ring-1 ring-inset ring-accent/20"
              )}
            >
              <Icon className={cn("size-5", active && "text-accent")} aria-hidden="true" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>
      <AccountStatus email={email} />
    </aside>
  );
}
