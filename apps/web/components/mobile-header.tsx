import { Brand } from "@/components/brand";

export function MobileHeader() {
  return (
    <header className="sticky top-0 z-30 flex h-16 items-center border-b border-border/60 bg-background/90 px-4 backdrop-blur-xl md:hidden">
      <Brand compact />
      <span className="ml-auto rounded-full border border-accent/20 bg-accent/[0.06] px-2.5 py-1 text-[11px] font-semibold text-accent">
        Demo
      </span>
    </header>
  );
}
