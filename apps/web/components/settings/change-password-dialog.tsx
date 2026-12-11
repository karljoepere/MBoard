"use client";

import { useId, useRef, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import {
  FormDialog,
  MutationStatus,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { passwordChangeErrorMessage } from "@/lib/client/password-change";
import { useHydrated } from "@/lib/client/use-hydrated";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/password-rules";

/**
 * "Change password" (M11a): Better Auth's own endpoint checks the current password, hashes the
 * new one and signs every other session out. Nothing is stored or compared here.
 */
export function ChangePasswordDialog({ onChanged }: { onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const trigger = useRef<HTMLButtonElement>(null);
  const statusId = useId();
  const rulesId = useId();
  const hydrated = useHydrated();
  const pending = state.kind === "pending";

  async function change(form: FormData) {
    const newPassword = String(form.get("newPassword") ?? "");
    if (newPassword !== String(form.get("confirmPassword") ?? "")) {
      setState({ kind: "error", message: "The new passwords don't match." });
      return;
    }
    setState({ kind: "pending" });
    const result = await authClient
      .changePassword({
        currentPassword: String(form.get("currentPassword") ?? ""),
        newPassword,
        revokeOtherSessions: true
      })
      .catch(() => null);
    if (!result || result.error) {
      setState({ kind: "error", message: passwordChangeErrorMessage(result?.error ?? null) });
      return;
    }
    setState({ kind: "idle" });
    setOpen(false);
    onChanged();
  }

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        disabled={!hydrated}
        onClick={() => {
          setState({ kind: "idle" });
          setOpen(true);
        }}
      >
        Change password
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(next) => (pending ? undefined : setOpen(next))}
        title="Change password"
        description="Your other sessions will be signed out."
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
      >
        <form
          className="mt-4 space-y-4"
          aria-describedby={statusId}
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending) void change(new FormData(event.currentTarget));
          }}
        >
          <label className="block text-sm font-medium">
            Current password
            <input
              className={fieldClassName}
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              maxLength={PASSWORD_MAX_LENGTH}
              required
            />
          </label>
          <div>
            <label className="block text-sm font-medium">
              New password
              <input
                className={fieldClassName}
                name="newPassword"
                type="password"
                autoComplete="new-password"
                minLength={PASSWORD_MIN_LENGTH}
                maxLength={PASSWORD_MAX_LENGTH}
                aria-describedby={rulesId}
                required
              />
            </label>
            <p id={rulesId} className="mt-1 text-xs text-muted">
              At least {PASSWORD_MIN_LENGTH} characters.
            </p>
          </div>
          <label className="block text-sm font-medium">
            Confirm new password
            <input
              className={fieldClassName}
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              minLength={PASSWORD_MIN_LENGTH}
              maxLength={PASSWORD_MAX_LENGTH}
              required
            />
          </label>
          <MutationStatus id={statusId} state={state} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={pending} aria-busy={pending}>
              {pending ? "Changing…" : "Change password"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
          </div>
        </form>
      </FormDialog>
    </>
  );
}
