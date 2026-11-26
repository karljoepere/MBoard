"use client";

import Link from "next/link";
import { useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";

export function InvitationRegistrationForm({ email, token }: { email: string; token: string }) {
  const [error, setError] = useState<string>();
  const [complete, setComplete] = useState(false);
  const [pending, setPending] = useState(false);
  if (complete) {
    return (
      <div role="status" className="space-y-4 text-sm leading-6">
        <p>Account created. Open the verification email before signing in.</p>
        <Link
          className="font-semibold text-accent underline"
          href={`/dev/mailbox?recipient=${encodeURIComponent(email)}`}
        >
          Open local email capture
        </Link>
        <span className="mx-2 text-muted">or</span>
        <Link className="font-semibold text-accent underline" href="/login">
          return to sign in
        </Link>
      </div>
    );
  }
  return (
    <form
      className="space-y-4"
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
        });
        setPending(false);
        if (!response.ok) {
          setError(
            "Registration failed. The invitation may be invalid or the submitted details need attention."
          );
          return;
        }
        setComplete(true);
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
      <Button className="w-full" type="submit" disabled={pending}>
        {pending ? "Creating account…" : "Create invited account"}
      </Button>
    </form>
  );
}
