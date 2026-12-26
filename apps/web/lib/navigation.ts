export const navigationItems = [
  { href: "/", icon: "LayoutDashboard", label: "Overview" },
  { href: "/maintenance", icon: "Wrench", label: "Maintenance" },
  { href: "/history", icon: "Clock3", label: "History" },
  { href: "/wheels-tires", icon: "Tire", label: "Wheels & Tires" },
  { href: "/fuel-consumption", icon: "Fuel", label: "Fuel" },
  // M8 (ADR-020): the page title and the navigation label are "Expenses" (route unchanged).
  { href: "/statistics-expenses", icon: "ChartNoAxesCombined", label: "Expenses" },
  { href: "/modifications", icon: "Layers3", label: "Modifications" },
  // M12c (owner's site sweep, 26 Dec 2026): Track Days is hidden and `/track-days` is a 404
  // until its own milestone builds the page.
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
