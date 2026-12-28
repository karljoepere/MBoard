"use client";

import Link from "next/link";
import { useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { CredentialSubmit } from "@/components/credential-submit";
import { LocalEmailLink } from "@/components/password-reset-forms";
import {
  REGISTERED,
  REGISTERED_WITHOUT_EMAIL,
  registrationFailure,
  VERIFICATION_SENT
} from "@/lib/auth-form-presentation";
import { useHydrated } from "@/lib/client/use-hydrated";

type Answer = {
  data?: { verificationEmailSent?: boolean };
  error?: { code?: string; message?: string };
} | null;

export function InvitationRegistrationForm({
  email,
  token,
  emailCapture
}: {
  email: string;
  token: string;
  emailCapture: boolean;
}) {
  const hydrated = useHydrated();
  const [error, setError] = useState<string>();
  const [complete, setComplete] = useState<"email-sent" | "email-failed">();
  const [pending, setPending] = useState(false);
  if (complete) {
    return (
      <div role="status" className="space-y-4 text-sm leading-6">
        <p>{complete === "email-sent" ? REGISTERED : REGISTERED_WITHOUT_EMAIL}</p>
        {complete === "email-sent" ? <p className="text-muted">{VERIFICATION_SENT}</p> : null}
        {emailCapture ? (
          <p>
            <LocalEmailLink recipient={email} />
          </p>
        ) : null}
        <Link className="font-semibold text-accent underline" href="/login">
          Go to sign in
        </Link>
      </div>
    );
  }
  return (
    <form
      method="post"
      className="space-y-4"
      data-ready={hydrated ? "true" : "false"}
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        setError(undefined);
        const form = new FormData(event.currentTarget);
        const response = await fetch("/api/v1/auth/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            email,
            token,
            name: String(form.get("name") ?? ""),
            password: String(form.get("password") ?? "")
          })
        }).catch(() => null);
        const answer = (await response?.json().catch(() => null)) as Answer;
        setPending(false);
        if (!response?.ok) {
          setError(
            registrationFailure(
              response ? { status: response.status, code: answer?.error?.code } : null,
              answer?.error?.message
            )
          );
          return;
        }
        setComplete(answer?.data?.verificationEmailSent === false ? "email-failed" : "email-sent");
      }}
    >
      <label className="block text-sm font-medium">
        Invited email
        <input className={fieldClassName} value={email} disabled />
      </label>
      <label className="block text-sm font-medium">
        Display name
        <input
          className={fieldClassName}
          name="name"
          autoComplete="name"
          maxLength={100}
          required
        />
      </label>
      <label className="block text-sm font-medium">
        Password
        <input
          className={fieldClassName}
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={128}
          required
        />
        <span className="mt-1 block text-xs text-muted">At least 12 characters.</span>
      </label>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <CredentialSubmit
        hydrated={hydrated}
        pending={pending}
        label="Create invited account"
        pendingLabel="Creating account…"
      />
    </form>
  );
}
