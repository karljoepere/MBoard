import {
  Car,
  ChevronLeft,
  ChevronRight,
  Database,
  RadioTower,
  Shield,
  User,
  type LucideIcon
} from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { PageHeader } from "@/components/page-header";
import {
  SETTINGS_SECTIONS,
  settingsSections,
  type SettingsSectionKey
} from "@/lib/settings-presentation";
import { cn } from "@/lib/utils";

const ICONS: Record<SettingsSectionKey, LucideIcon> = {
  account: User,
  garage: Car,
  bmw: RadioTower,
  data: Database,
  admin: Shield
};

type Role = "member" | "administrator";

/**
 * From the `md` breakpoint (where the app's sidebar appears) the section list stands beside the
 * section; on phones each section is its own page with a link back to the list. The content
 * column is a container, because beside both lists it is narrower than the viewport suggests, and
 * at most 960 px wide, because the cards look empty when they stretch across a large screen.
 */
function SettingsColumns({
  current,
  role,
  children
}: {
  current: SettingsSectionKey;
  role: Role;
  children: ReactNode;
}) {
  return (
    <div className="md:grid md:grid-cols-[10.5rem_minmax(0,1fr)] md:items-start md:gap-4 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-8">
      <nav aria-label="Settings sections" className="hidden md:block">
        <ul className="space-y-1">
          {settingsSections(role).map(({ key, href, label }) => {
            const Icon = ICONS[key];
            const active = key === current;
            return (
              <li key={key}>
                <Link
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium text-muted transition-colors hover:bg-white/[0.04] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active &&
                      "bg-surface-raised text-foreground shadow-[inset_2px_0_0_0_var(--accent)] hover:bg-surface-raised"
                  )}
                >
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  {label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="@container min-w-0 max-w-[960px]" data-testid="settings-section">
        {children}
      </div>
    </div>
  );
}

/** A section's own page. */
export function SettingsSectionPage({
  current,
  role,
  children
}: {
  current: SettingsSectionKey;
  role: Role;
  children: ReactNode;
}) {
  const title = SETTINGS_SECTIONS.find(({ key }) => key === current)?.label ?? "Settings";
  return (
    <>
      <Link
        href="/settings"
        className="mb-2 inline-flex min-h-11 items-center gap-1 rounded-lg pr-2 text-sm font-semibold text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden"
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        Settings
      </Link>
      <PageHeader title={title} />
      <SettingsColumns current={current} role={role}>
        {children}
      </SettingsColumns>
    </>
  );
}

/**
 * `/settings`: the section list on phones; the list with the Account section beside it from `md`.
 * The Account section is rendered once and hidden below the breakpoint.
 */
export function SettingsIndexPage({
  role,
  subtitles,
  children
}: {
  role: Role;
  subtitles: Record<SettingsSectionKey, string>;
  children: ReactNode;
}) {
  return (
    <>
      <PageHeader title="Settings" />
      <nav aria-label="Settings" className="md:hidden">
        <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface/80 shadow-card">
          {settingsSections(role).map(({ key, href, label }) => {
            const Icon = ICONS[key];
            return (
              <li key={key}>
                <Link
                  href={href}
                  className="flex min-h-16 items-center gap-3 px-4 py-2 hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <Icon className="size-5 shrink-0 text-accent" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">{label}</span>
                    <span className="block truncate text-xs text-muted">{subtitles[key]}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="hidden md:block">
        <SettingsColumns current="account" role={role}>
          {children}
        </SettingsColumns>
      </div>
    </>
  );
}
