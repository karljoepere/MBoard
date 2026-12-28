"use client";

import Link from "next/link";
import { useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { CredentialSubmit } from "@/components/credential-submit";
import {
  emailRequestFailure,
  PASSWORD_RESET_SENT,
  passwordResetFailure
} from "@/lib/auth-form-presentation";
import { requestPasswordReset, resetPassword } from "@/lib/client/auth-request";
import { useHydrated } from "@/lib/client/use-hydrated";

export function RequestPasswordResetForm({ emailCapture }: { emailCapture: boolean }) {
  const hydrated = useHydrated();
  const [sentTo, setSentTo] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  return (
    <form
      method="post"
      className="space-y-4"
      data-ready={hydrated ? "true" : "false"}
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        setError(undefined);
        setSentTo(undefined);
        const email = String(new FormData(event.currentTarget).get("email") ?? "")
          .trim()
          .toLowerCase();
        const result = await requestPasswordReset(email);
        setPending(false);
        if (result.ok) setSentTo(email);
        else setError(emailRequestFailure(result.failure));
      }}
    >
      <label className="block text-sm font-medium">
        Email
        <input className={fieldClassName} name="email" type="email" autoComplete="email" required />
      </label>
      {sentTo ? (
        <div role="status" className="space-y-2 text-sm text-muted">
          <p>{PASSWORD_RESET_SENT}</p>
          {emailCapture ? <LocalEmailLink recipient={sentTo} /> : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <CredentialSubmit
        hydrated={hydrated}
        pending={pending}
        label="Request reset link"
        pendingLabel="Requesting…"
      />
      <Link className="text-sm text-accent underline" href="/login">
        Back to sign in
      </Link>
    </form>
  );
}

/** Development and tests keep emails in a local mailbox; production never shows this. */
export function LocalEmailLink({ recipient }: { recipient: string }) {
  return (
    <Link
      className="font-semibold text-accent underline"
      href={`/dev/mailbox?recipient=${encodeURIComponent(recipient)}`}
    >
      Open local email capture
    </Link>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const hydrated = useHydrated();
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  return (
    <form
      method="post"
      className="space-y-4"
      data-ready={hydrated ? "true" : "false"}
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        setError(undefined);
        setComplete(false);
        const form = new FormData(event.currentTarget);
        const result = await resetPassword(token, String(form.get("password") ?? ""));
        setPending(false);
        if (result.ok) setComplete(true);
        else setError(passwordResetFailure(result.failure));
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
      {complete ? (
        <p role="status" className="text-sm text-muted">
          Password changed and existing sessions revoked. You can sign in now.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <CredentialSubmit
        hydrated={hydrated}
        pending={pending}
        disabled={!token}
        label="Set new password"
        pendingLabel="Updating…"
      />
      <Link className="text-sm text-accent underline" href="/login">
        Back to sign in
      </Link>
    </form>
  );
}
