import { Camera, CircleDollarSign, ClipboardPlus, Fuel, ListTodo, Repeat2 } from "lucide-react";

import { Button } from "@/components/ui/button";

const actions = [
  { icon: ClipboardPlus, label: "Log maintenance", milestone: "Milestone 5" },
  { icon: Fuel, label: "Add refuel", milestone: "Milestone 7" },
  { icon: Repeat2, label: "Switch tire set", milestone: "Milestone 6" },
  { icon: CircleDollarSign, label: "Add expense", milestone: "Milestone 5" },
  { icon: ListTodo, label: "Add action item", milestone: "Milestone 5" },
  { icon: Camera, label: "Add photo", milestone: "Milestone 10" }
] as const;

export function QuickActions({ compact = false }: { compact?: boolean }) {
  return (
    <div className={compact ? "grid gap-2" : "grid gap-2 sm:grid-cols-2 xl:grid-cols-3"}>
      {actions.map(({ icon: Icon, label, milestone }) => (
        <Button
          key={label}
          type="button"
          variant="subtle"
          className="h-auto min-h-14 justify-start px-3 py-2 text-left"
          disabled
          title={`${label} becomes available in ${milestone}`}
        >
          <Icon className="size-5 shrink-0 text-accent" aria-hidden="true" />
          <span>
            <span className="block">{label}</span>
            <span className="block text-[10px] font-normal text-muted">
              Available in {milestone}
            </span>
          </span>
        </Button>
      ))}
    </div>
  );
}
