export const navigationItems = [
  { href: "/", icon: "LayoutDashboard", label: "Overview" },
  { href: "/maintenance", icon: "Wrench", label: "Maintenance" },
  { href: "/history", icon: "Clock3", label: "History" },
  { href: "/wheels-tires", icon: "Disc3", label: "Wheels & Tires" },
  { href: "/fuel-consumption", icon: "Fuel", label: "Fuel & Consumption" },
  {
    href: "/statistics-expenses",
    icon: "ChartNoAxesCombined",
    label: "Statistics & Expenses"
  },
  { href: "/modifications", icon: "Layers3", label: "Modifications" },
  { href: "/track-days", icon: "Flag", label: "Track Days" },
  { href: "/factory-specification", icon: "FileSliders", label: "Factory Specification" },
  { href: "/gallery", icon: "Images", label: "Gallery" },
  { href: "/settings", icon: "Settings", label: "Settings" }
] as const;

export const persistentMobileItems = navigationItems.slice(0, 3);
export const moreMobileItems = navigationItems.slice(3);

export function isNavigationItemActive(pathname: string, href: string): boolean {
  if (href === "/") {
    return pathname === href;
  }

  return pathname === href || pathname.startsWith(`${href}/`);
}
