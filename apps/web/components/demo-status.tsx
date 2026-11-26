import { CircleDotDashed } from "lucide-react";

export function DemoStatus() {
  return (
    <div className="rounded-xl border border-accent/20 bg-accent/[0.05] p-3">
      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
        <CircleDotDashed className="size-4 text-accent" aria-hidden="true" />
        Fictional demo mode
      </div>
      <p className="mt-1 text-xs leading-5 text-muted">No live BMW connection or owner data</p>
    </div>
  );
}
