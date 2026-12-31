"use client";

import type { ReminderPreferences, ReminderType } from "@mboard/domain";
import { useId, useState } from "react";

import { MutationStatus, type MutationState } from "@/components/maintenance/form-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { sendJson } from "@/lib/client/maintenance-forms";
import { useHydrated } from "@/lib/client/use-hydrated";
import { cn } from "@/lib/utils";

const TYPES: ReadonlyArray<{ type: ReminderType; label: string; explanation: string }> = [
  {
    type: "maintenance",
    label: "Maintenance",
    explanation: "Once when work from your schedules is coming up, and once when it is due."
  },
  {
    type: "deadlines",
    label: "Issues and tasks with a deadline",
    explanation: "7 days before the deadline, and on the day."
  },
  {
    type: "bmw",
    label: "BMW connection",
    explanation: "When BMW needs you to sign in again, and once more after 3 days."
  }
];

/**
 * Settings › Account, "Email reminders" (M12d, ADR-028). A switch saves at once and moves only
 * when the server confirmed it, so a failure leaves it where it was.
 */
export function RemindersCard({
  initial,
  hasBmwConnection
}: {
  initial: ReminderPreferences;
  /** Without one the BMW switch has nothing to do. Its stored value stays as it is (M12i). */
  hasBmwConnection: boolean;
}) {
  const types = TYPES.filter(({ type }) => type !== "bmw" || hasBmwConnection);
  const [preferences, setPreferences] = useState(initial);
  const [saving, setSaving] = useState<ReminderType | null>(null);
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [previewing, setPreviewing] = useState(false);
  const hydrated = useHydrated();
  const id = useId();
  const busy = !hydrated || saving !== null || previewing;

  async function toggle(type: ReminderType, label: string) {
    const next = !preferences[type];
    setSaving(type);
    setState({ kind: "pending" });
    const result = await sendJson<ReminderPreferences>("/api/v1/reminder-preferences", "PATCH", {
      [type]: next
    });
    setSaving(null);
    if (!result.ok) return setState({ kind: "error", message: result.message });
    setPreferences(result.data);
    setState({ kind: "success", message: `${label}: ${result.data[type] ? "on" : "off"}. Saved.` });
  }

  async function preview() {
    setPreviewing(true);
    setState({ kind: "pending" });
    const result = await sendJson<{ empty: boolean }>(
      "/api/v1/reminder-preferences/preview",
      "POST"
    );
    setPreviewing(false);
    if (!result.ok) return setState({ kind: "error", message: result.message });
    setState({
      kind: "success",
      message: result.data.empty
        ? "Preview sent to your email. There is nothing to remind you about today."
        : "Preview sent to your email."
    });
  }

  return (
    <Card aria-labelledby={`${id}-heading`} data-testid="reminders-card">
      <CardHeader className="pb-3">
        <div>
          <h2 id={`${id}-heading`} className="text-lg font-semibold">
            Email reminders
          </h2>
          <p className="mt-1 text-sm text-muted">Sent at 08:00 when something is due.</p>
        </div>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-border rounded-xl border border-border">
          {types.map(({ type, label, explanation }) => {
            const on = preferences[type];
            return (
              <li key={type} className="flex items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p id={`${id}-${type}`} className="text-sm font-medium">
                    {label}
                  </p>
                  <p id={`${id}-${type}-text`} className="mt-0.5 text-sm text-muted">
                    {explanation}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-labelledby={`${id}-${type}`}
                  aria-describedby={`${id}-${type}-text`}
                  aria-busy={saving === type}
                  disabled={busy}
                  onClick={() => void toggle(type, label)}
                  className="flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-1 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <span aria-hidden="true" className="w-7 text-right text-muted">
                    {on ? "On" : "Off"}
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex h-6 w-11 items-center rounded-full border border-border p-0.5 transition-colors",
                      on ? "justify-end bg-primary" : "justify-start bg-white/10"
                    )}
                  >
                    <span className="size-[1.125rem] rounded-full bg-white" />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" disabled={busy} onClick={() => void preview()}>
            {previewing ? "Sending…" : "Send me a preview"}
          </Button>
          <MutationStatus id={`${id}-status`} state={state} />
        </div>
      </CardContent>
    </Card>
  );
}
