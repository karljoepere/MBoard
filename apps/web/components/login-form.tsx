"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { CredentialSubmit } from "@/components/credential-submit";
import { Button } from "@/components/ui/button";
import {
  emailRequestFailure,
  signInFailure,
  VERIFICATION_SENT
} from "@/lib/auth-form-presentation";
import { requestVerificationEmail } from "@/lib/client/auth-request";
import { loadPageAfterAuthChange } from "@/lib/client/full-page-load";
import {
  signInWithPassword,
  verifySignInBackupCode,
  verifySignInCode
} from "@/lib/client/two-factor";
import { useHydrated } from "@/lib/client/use-hydrated";
import {
  cleanAuthenticatorCode,
  cleanBackupCode,
  codeStepFailure
} from "@/lib/two-factor-presentation";

const PASSWORD_HEADING = {
  title: "Sign in",
  description: "Private, invite-only access to your own garage."
};
const CODE_HEADING = {
  title: "Enter your code",
  description: "Open your authenticator app and enter the 6-digit code for MBoard."
};
const BACKUP_HEADING = {
  title: "Enter your code",
  description: "Enter one of your backup codes. Each code works once."
};

type Step = "password" | "code" | "backup";

/**
 * Sign-in (M2) with the second step of two-factor sign-in (M12b, ADR-027) on the same page: the
 * password form is replaced by the code form without a page load. Until a code is accepted there
 * is no session, so nothing of the dashboard can appear; the password is never kept.
 */
export function LoginForm() {
  const [step, setStep] = useState<Step>("password");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  /** The address whose verification email can be sent again; only after its right password. */
  const [unverified, setUnverified] = useState<string>();
  const hydrated = useHydrated();
  const heading =
    step === "password" ? PASSWORD_HEADING : step === "code" ? CODE_HEADING : BACKUP_HEADING;

  function restart(message?: string) {
    setStep("password");
    setError(message);
  }

  return (
    <div>
      <div className="mb-5">
        <h1 className="text-2xl font-bold tracking-tight">{heading.title}</h1>
        <p className="mt-2 text-sm leading-6 text-muted">{heading.description}</p>
      </div>
      {step === "password" ? (
        <form
          // Defence in depth with `CredentialSubmit`: even a native submit before React is
          // interactive sends credentials in a request body, never in the URL.
          method="post"
          className="space-y-4"
          data-ready={hydrated ? "true" : "false"}
          onSubmit={async (event) => {
            event.preventDefault();
            setPending(true);
            setError(undefined);
            setUnverified(undefined);
            const form = new FormData(event.currentTarget);
            const email = String(form.get("email") ?? "")
              .trim()
              .toLowerCase();
            const result = await signInWithPassword(email, String(form.get("password") ?? ""));
            if (result.kind === "signed-in") {
              // "Signing in…" stays until the Overview has loaded.
              loadPageAfterAuthChange("/");
              return;
            }
            setPending(false);
            if (result.kind === "failed") {
              const failure = signInFailure(result.failure);
              setError(failure.message);
              if (failure.unverified) setUnverified(email);
              return;
            }
            // The code is required: the password leaves the page with the form; "Back to
            // sign-in" starts empty.
            setStep("code");
          }}
        >
          <label className="block text-sm font-medium">
            Email
            <input
              className={fieldClassName}
              name="email"
              type="email"
              autoComplete="email"
              required
            />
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
          {unverified ? <ResendVerification key={unverified} email={unverified} /> : null}
          <CredentialSubmit
            hydrated={hydrated}
            pending={pending}
            label="Sign in"
            pendingLabel="Signing in…"
            loadingTestId="sign-in-loading"
          />
          <div className="flex flex-wrap justify-between gap-3 text-sm">
            <Link
              className="text-accent underline-offset-4 hover:underline"
              href="/forgot-password"
            >
              Forgot password?
            </Link>
            <span className="text-muted">Accounts require an invitation.</span>
          </div>
        </form>
      ) : (
        <CodeStepForm
          key={step}
          kind={step === "code" ? "app" : "backup"}
          onSwitch={() => setStep(step === "code" ? "backup" : "code")}
          onRestart={restart}
          // "Checking…" stays until the Overview has loaded.
          onSignedIn={() => loadPageAfterAuthChange("/")}
        />
      )}
    </div>
  );
}

/** The answer is the same whether an email went out or a limit was reached (M12g). */
function ResendVerification({ email }: { email: string }) {
  const [state, setState] = useState<"idle" | "pending" | "sent">("idle");
  const [error, setError] = useState<string>();
  if (state === "sent")
    return (
      <p role="status" className="text-sm text-muted">
        {VERIFICATION_SENT}
      </p>
    );
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={state === "pending"}
        aria-busy={state === "pending"}
        onClick={async () => {
          setState("pending");
          setError(undefined);
          const result = await requestVerificationEmail(email);
          if (result.ok) {
            setState("sent");
            return;
          }
          setState("idle");
          setError(emailRequestFailure(result.failure));
        }}
      >
        {state === "pending" ? "Sending…" : "Send the verification email again"}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function CodeStepForm({
  kind,
  onSwitch,
  onRestart,
  onSignedIn
}: {
  kind: "app" | "backup";
  onSwitch: () => void;
  onRestart: (message?: string) => void;
  onSignedIn: () => void;
}) {
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const hintId = useId();

  useEffect(() => {
    input.current?.focus();
  }, []);

  return (
    <form
      method="post"
      className="space-y-4"
      data-step={kind === "app" ? "code" : "backup"}
      onSubmit={async (event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const typed = String(form.get("code") ?? "");
        const code = kind === "app" ? cleanAuthenticatorCode(typed) : cleanBackupCode(typed);
        if (!code) {
          setError(
            kind === "app"
              ? "Enter the 6 digits from the app."
              : "Enter a backup code like ABCDE-12345."
          );
          input.current?.focus();
          return;
        }
        const rememberDevice = form.get("rememberDevice") === "on";
        setPending(true);
        setError(undefined);
        const result =
          kind === "app"
            ? await verifySignInCode(code, rememberDevice)
            : await verifySignInBackupCode(code, rememberDevice);
        if (result.ok) {
          onSignedIn();
          return;
        }
        setPending(false);
        const outcome = codeStepFailure(result.failure, kind);
        if (outcome.restart) {
          onRestart(outcome.message);
          return;
        }
        setError(outcome.message);
        input.current?.select();
      }}
    >
      <div>
        <label className="block text-sm font-medium" htmlFor={`${hintId}-input`}>
          {kind === "app" ? "6-digit code" : "Backup code"}
        </label>
        {kind === "app" ? (
          <input
            ref={input}
            id={`${hintId}-input`}
            className={`${fieldClassName} font-mono text-lg tracking-[0.3em]`}
            name="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            // Up to 6 digits with spaces between them, as some apps copy it.
            maxLength={16}
            aria-describedby={error ? errorId : undefined}
            aria-invalid={error ? true : undefined}
            required
          />
        ) : (
          <input
            ref={input}
            id={`${hintId}-input`}
            className={`${fieldClassName} font-mono text-lg tracking-wider`}
            name="code"
            type="text"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={24}
            aria-describedby={error ? errorId : undefined}
            aria-invalid={error ? true : undefined}
            required
          />
        )}
      </div>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input name="rememberDevice" type="checkbox" className="size-5 accent-accent" />
        Remember this device for 30 days
      </label>
      {error ? (
        <p id={errorId} role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button className="w-full" type="submit" disabled={pending} aria-busy={pending}>
        {pending ? "Checking…" : "Continue"}
      </Button>
      <div className="flex flex-wrap justify-between gap-3 text-sm">
        <button
          type="button"
          className="min-h-11 text-accent underline-offset-4 hover:underline"
          onClick={onSwitch}
          disabled={pending}
        >
          {kind === "app" ? "Use a backup code" : "Use the authenticator app"}
        </button>
        <button
          type="button"
          className="min-h-11 text-accent underline-offset-4 hover:underline"
          onClick={() => onRestart()}
          disabled={pending}
        >
          Back to sign-in
        </button>
      </div>
    </form>
  );
}
