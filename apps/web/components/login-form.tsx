"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

export function LoginForm() {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  return (
    <form
      className="space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        setError(undefined);
        const form = new FormData(event.currentTarget);
        const result = await authClient.signIn.email({
          email: String(form.get("email") ?? "")
            .trim()
            .toLowerCase(),
          password: String(form.get("password") ?? ""),
          rememberMe: true
        });
        setPending(false);
        if (result.error) {
          setError("Sign-in failed. Check your credentials and verify your email.");
          return;
        }
        router.push("/");
        router.refresh();
      }}
    >
      <label className="block text-sm font-medium">
        Email
        <input className={fieldClassName} name="email" type="email" autoComplete="email" required />
      </label>
      <label className="block text-sm font-medium">
        Password
        <input
          className={fieldClassName}
          name="password"
          type="password"
          autoComplete="current-password"
          minLength={12}
          required
        />
      </label>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button className="w-full" type="submit" disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </Button>
      <div className="flex flex-wrap justify-between gap-3 text-sm">
        <Link className="text-accent underline-offset-4 hover:underline" href="/forgot-password">
          Forgot password?
        </Link>
        <span className="text-muted">Accounts require an invitation.</span>
      </div>
    </form>
  );
}
