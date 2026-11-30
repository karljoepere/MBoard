import { BrandHomeLink } from "@/components/brand";

export function MobileHeader({ vehicleName }: { vehicleName: string | null }) {
  return (
    <header className="sticky top-0 z-30 flex h-16 items-center border-b border-border/60 bg-background/90 px-4 backdrop-blur-xl md:hidden">
      <BrandHomeLink compact />
      <span className="ml-auto max-w-[45%] truncate rounded-full border border-border px-2.5 py-1 text-[11px] font-semibold text-muted">
        {vehicleName ?? "No vehicle"}
      </span>
    </header>
  );
}
