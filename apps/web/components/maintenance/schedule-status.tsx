import type { DueEvaluation, DueStatus } from "@mboard/domain";
import { AlertCircle, AlertTriangle, CheckCircle2, CircleHelp, Clock } from "lucide-react";

import { dueStatusLabel, progressText } from "@/lib/maintenance-presentation";
import { cn } from "@/lib/utils";

const STATUS_STYLE: Record<DueStatus, { icon: typeof AlertTriangle; className: string }> = {
  overdue: { icon: AlertTriangle, className: "border-danger/50 text-danger" },
  due: { icon: AlertCircle, className: "border-warning/60 text-warning" },
  approaching: { icon: Clock, className: "border-warning/40 text-warning" },
  ok: { icon: CheckCircle2, className: "border-success/40 text-success" },
  unknown: { icon: CircleHelp, className: "border-border text-muted" }
};

/** Status is always conveyed by its text label and icon, never by colour alone. */
export function DueStatusBadge({ status, partial }: { status: DueStatus; partial?: boolean }) {
  const { icon: Icon, className } = STATUS_STYLE[status];
  return (
    <span
      data-testid="due-status"
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold",
        className
      )}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {dueStatusLabel(status)}
      {partial ? <span className="font-normal text-muted"> · partial</span> : null}
    </span>
  );
}

/** A labelled progress bar; the raw over-interval amount stays in the text. */
export function DueProgress({ evaluation, label }: { evaluation: DueEvaluation; label: string }) {
  const text = progressText(evaluation);
  if (!evaluation.progress || !text) return null;
  const percent = Math.round(evaluation.progress.display * 100);
  return (
    <div className="mt-2">
      <div
        role="progressbar"
        aria-label={`${label} interval used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={text}
        className="h-1.5 overflow-hidden rounded-full bg-white/10"
      >
        <div
          className={cn(
            "h-full rounded-full",
            evaluation.status === "overdue"
              ? "bg-danger-strong"
              : evaluation.status === "ok"
                ? "bg-accent"
                : "bg-warning"
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="mt-1 text-[11px] text-muted">{text}</p>
    </div>
  );
}
