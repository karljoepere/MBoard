"use client";

import Link from "next/link";
import { useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

export function RequestPasswordResetForm() {
  const [complete, setComplete] = useState(false);
  const [pending, setPending] = useState(false);
  return (
    <form
      className="space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        const form = new FormData(event.currentTarget);
        await authClient.requestPasswordReset({
          email: String(form.get("email") ?? "")
            .trim()
            .toLowerCase(),
          redirectTo: "/reset-password"
        });
        setPending(false);
        setComplete(true);
      }}
    >
      <label className="block text-sm font-medium">
        Email
        <input className={fieldClassName} name="email" type="email" autoComplete="email" required />
      </label>
      {complete ? (
        <p role="status" className="text-sm text-muted">
          If the account exists, a reset link has been captured for local delivery.
        </p>
      ) : null}
      <Button className="w-full" type="submit" disabled={pending}>
        {pending ? "Requesting…" : "Request reset link"}
      </Button>
      <Link className="text-sm text-accent underline" href="/login">
        Back to sign in
      </Link>
    </form>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const [message, setMessage] = useState<string>();
  const [pending, setPending] = useState(false);
  return (
    <form
      className="space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        setMessage(undefined);
        const form = new FormData(event.currentTarget);
        const result = await authClient.resetPassword({
          token,
          newPassword: String(form.get("password") ?? "")
        });
        setPending(false);
        setMessage(
          result.error
            ? "The reset link is invalid or expired."
            : "Password changed and existing sessions revoked. You can sign in now."
        );
      }}
    >
      <label className="block text-sm font-medium">
        New password
        <input
          className={fieldClassName}
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={128}
          required
        />
      </label>
      {message ? (
        <p role="status" className="text-sm text-muted">
          {message}
        </p>
      ) : null}
      <Button className="w-full" type="submit" disabled={pending || !token}>
        {pending ? "Updating…" : "Set new password"}
      </Button>
      <Link className="text-sm text-accent underline" href="/login">
        Back to sign in
      </Link>
    </form>
  );
}
