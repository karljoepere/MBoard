"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, type ReactNode } from "react";

import { fieldClassName } from "@/components/auth-shell";
import {
  FormDialog,
  MutationStatus,
  type MutationState
} from "@/components/maintenance/form-dialog";
import { QrCode } from "@/components/settings/qr-code";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  confirmTwoFactor,
  createNewBackupCodes,
  startTwoFactorSetup,
  turnOffTwoFactor
} from "@/lib/client/two-factor";
import { useHydrated } from "@/lib/client/use-hydrated";
import { PASSWORD_MAX_LENGTH } from "@/lib/password-rules";
import {
  BACKUP_CODES_FILE_NAME,
  backupCodesLine,
  backupCodesText,
  backupCodesWarning,
  cleanAuthenticatorCode,
  groupSetupKey,
  setupKeyFromUri,
  twoFactorSettingsFailure
} from "@/lib/two-factor-presentation";

export type TwoFactorCardStatus = { enabled: boolean; backupCodesRemaining: number | null };

/**
 * Settings › Account, "Two-factor sign-in" (M12b, ADR-027). The server sends only whether it is
 * on and how many backup codes are unused; the setup key and the codes exist only in the open
 * dialog's state and are gone when it closes.
 */
export function TwoFactorCard({
  status,
  onSessionsChanged
}: {
  status: TwoFactorCardStatus;
  /** Turning on or off replaces the current session (and turning on signs the others out). */
  onSessionsChanged: () => void;
}) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const warning = status.enabled ? backupCodesWarning(status.backupCodesRemaining) : null;
  return (
    <Card aria-labelledby="two-factor-heading">
      <CardHeader className="pb-3">
        <h2 id="two-factor-heading" className="text-lg font-semibold">
          Two-factor sign-in
        </h2>
      </CardHeader>
      <CardContent>
        {status.enabled ? (
          <>
            <p className="text-sm">
              <span className="font-medium text-success">On</span>
              <span className="text-muted"> · </span>
              <span data-testid="backup-codes-remaining">
                {backupCodesLine(status.backupCodesRemaining)}
              </span>
            </p>
            {warning ? <p className="mt-2 text-sm text-warning">{warning}</p> : null}
            <div className="mt-4 flex flex-wrap gap-2">
              <NewBackupCodesDialog
                onCreated={() => {
                  setMessage("New backup codes created. The old ones no longer work.");
                  router.refresh();
                }}
              />
              <TurnOffDialog
                onTurnedOff={() => {
                  setMessage("Two-factor sign-in is off.");
                  onSessionsChanged();
                  router.refresh();
                }}
              />
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-muted">Ask for a code from your phone when you sign in.</p>
            <div className="mt-4">
              <TurnOnDialog
                onTurnedOn={() => onSessionsChanged()}
                onClosedAfterTurningOn={() => {
                  setMessage("Two-factor sign-in is on. Your other devices were signed out.");
                  router.refresh();
                }}
              />
            </div>
          </>
        )}
        <p role="status" className="text-sm text-success not-empty:mt-4">
          {message}
        </p>
      </CardContent>
    </Card>
  );
}

/** A dialog opened from an outline button that gets the focus back when the dialog closes. */
function useDialog() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const hydrated = useHydrated();
  const onCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    trigger.current?.focus();
  };
  return { open, setOpen, trigger, hydrated, onCloseAutoFocus };
}

function PasswordField() {
  return (
    <label className="block text-sm font-medium">
      Password
      <input
        className={fieldClassName}
        name="password"
        type="password"
        autoComplete="current-password"
        maxLength={PASSWORD_MAX_LENGTH}
        required
        autoFocus
      />
    </label>
  );
}

type Setup = { uri: string; key: string; codes: string[] };

function TurnOnDialog({
  onTurnedOn,
  onClosedAfterTurningOn
}: {
  onTurnedOn: () => void;
  onClosedAfterTurningOn: () => void;
}) {
  const { open, setOpen, trigger, hydrated, onCloseAutoFocus } = useDialog();
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [setup, setSetup] = useState<Setup | null>(null);
  const [turnedOn, setTurnedOn] = useState(false);
  const statusId = useId();
  const pending = state.kind === "pending";

  function close() {
    setOpen(false);
    // Nothing of the setup stays in memory; before the code is confirmed, nothing is on.
    setSetup(null);
    setState({ kind: "idle" });
    if (turnedOn) {
      setTurnedOn(false);
      onClosedAfterTurningOn();
    }
  }

  async function start(form: FormData) {
    setState({ kind: "pending" });
    const result = await startTwoFactorSetup(String(form.get("password") ?? ""));
    if (!result.ok) {
      setState({ kind: "error", message: twoFactorSettingsFailure(result.failure) });
      return;
    }
    const key = setupKeyFromUri(result.data.totpURI);
    if (!key || result.data.backupCodes.length === 0) {
      setState({ kind: "error", message: "That didn't work. Try again." });
      return;
    }
    setSetup({ uri: result.data.totpURI, key, codes: result.data.backupCodes });
    setState({ kind: "idle" });
  }

  async function confirm(form: FormData) {
    const code = cleanAuthenticatorCode(String(form.get("code") ?? ""));
    if (!code) {
      setState({ kind: "error", message: "Enter the 6 digits from the app." });
      return;
    }
    setState({ kind: "pending" });
    const result = await confirmTwoFactor(code);
    if (!result.ok) {
      setState({ kind: "error", message: twoFactorSettingsFailure(result.failure) });
      return;
    }
    setState({ kind: "idle" });
    setTurnedOn(true);
    onTurnedOn();
  }

  const step = turnedOn ? 3 : setup ? 2 : 1;
  const descriptions: Record<number, string> = {
    1: "Step 1 of 3. Enter your password to start.",
    2: "Step 2 of 3. Add MBoard to your authenticator app, then enter the code it shows.",
    3: "Step 3 of 3. Save your backup codes."
  };

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        disabled={!hydrated}
        onClick={() => {
          setState({ kind: "idle" });
          setSetup(null);
          setTurnedOn(false);
          setOpen(true);
        }}
      >
        Turn on
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(next) => (pending ? undefined : next ? setOpen(true) : close())}
        title="Turn on two-factor sign-in"
        description={descriptions[step] ?? ""}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {step === 1 ? (
          <form
            key="password"
            className="mt-4 space-y-4"
            aria-describedby={statusId}
            onSubmit={(event) => {
              event.preventDefault();
              if (!pending) void start(new FormData(event.currentTarget));
            }}
          >
            <PasswordField />
            <MutationStatus id={statusId} state={state} />
            <DialogButtons pending={pending} label="Continue" onCancel={close} />
          </form>
        ) : null}
        {step === 2 && setup ? (
          <form
            key="scan"
            className="mt-4 space-y-4"
            aria-describedby={statusId}
            onSubmit={(event) => {
              event.preventDefault();
              if (!pending) void confirm(new FormData(event.currentTarget));
            }}
          >
            <SetupInstructions setup={setup} />
            <label className="block text-sm font-medium">
              6-digit code
              <input
                className={fieldClassName}
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={16}
                required
              />
            </label>
            <MutationStatus id={statusId} state={state} />
            <DialogButtons pending={pending} label="Turn on" onCancel={close} />
          </form>
        ) : null}
        {step === 3 && setup ? (
          <div className="mt-4 space-y-4">
            <p className="rounded-xl border border-success/40 bg-success/10 p-3 text-sm">
              Two-factor sign-in is on. Your other devices were signed out.
            </p>
            <BackupCodes codes={setup.codes} onDone={close} />
          </div>
        ) : null}
      </FormDialog>
    </>
  );
}

/**
 * The QR code for a PC, and on a phone first the link that opens the authenticator app and the
 * setup key to type in.
 */
function SetupInstructions({ setup }: { setup: Setup }) {
  const [copied, setCopied] = useState(false);
  const keyId = useId();
  return (
    <div className="flex flex-col gap-4 md:flex-row md:items-start">
      <div className="order-2 self-center md:order-1 md:self-start">
        <QrCode value={setup.uri} label="QR code to add MBoard to an authenticator app" />
        <p className="mt-1 text-center text-xs text-muted">Scan with your phone&apos;s camera.</p>
      </div>
      <div className="order-1 min-w-0 space-y-3 text-sm md:order-2">
        <p>
          <a
            href={setup.uri}
            className="font-medium text-accent underline underline-offset-4 hover:text-accent/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Open in authenticator app
          </a>
        </p>
        <div>
          <p id={keyId} className="text-muted">
            Or type this setup key into the app:
          </p>
          <p
            aria-labelledby={keyId}
            className="mt-1 break-all font-mono text-base tracking-wide"
            data-testid="two-factor-setup-key"
          >
            {groupSetupKey(setup.key)}
          </p>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="mt-1 -ml-2"
            onClick={() => {
              void navigator.clipboard
                ?.writeText(setup.key)
                .then(() => setCopied(true))
                .catch(() => setCopied(false));
            }}
          >
            {copied ? "Key copied" : "Copy key"}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** The new backup codes, to copy or download; "Done" waits for the tick. */
function BackupCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [createdAt] = useState(() => new Date());
  const text = backupCodesText(codes, createdAt);
  return (
    <div className="space-y-4">
      <ul
        aria-label="Backup codes"
        className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-xl border border-border p-3 font-mono text-sm sm:text-base"
        data-testid="backup-codes"
      >
        {codes.map((code) => (
          <li key={code} className="break-all">
            {code}
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted">
        Each code works once. Keep them somewhere other than this phone.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          autoFocus
          onClick={() => {
            void navigator.clipboard
              ?.writeText(text)
              .then(() => setCopied(true))
              .catch(() => setCopied(false));
          }}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
            const link = document.createElement("a");
            link.href = url;
            link.download = BACKUP_CODES_FILE_NAME;
            document.body.append(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
        >
          Download
        </Button>
      </div>
      <label className="flex items-center gap-3 text-sm font-medium">
        <input
          type="checkbox"
          className="size-5 accent-accent"
          checked={saved}
          onChange={(event) => setSaved(event.currentTarget.checked)}
        />
        I saved my backup codes
      </label>
      <Button type="button" disabled={!saved} onClick={onDone}>
        Done
      </Button>
    </div>
  );
}

function DialogButtons({
  pending,
  label,
  onCancel,
  destructive = false
}: {
  pending: boolean;
  label: string;
  onCancel: () => void;
  destructive?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="submit"
        disabled={pending}
        aria-busy={pending}
        className={destructive ? "bg-danger-strong hover:bg-danger-strong/85" : undefined}
      >
        {pending ? "Working…" : label}
      </Button>
      <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

function PasswordDialog({
  triggerLabel,
  title,
  description,
  submitLabel,
  destructive,
  onSubmit,
  onClosed,
  children
}: {
  triggerLabel: string;
  title: string;
  description: string;
  submitLabel: string;
  destructive?: boolean;
  /** Returns an error message, or `null` when done. */
  onSubmit: (password: string) => Promise<string | null>;
  onClosed?: () => void;
  /** Shown instead of the form once `onSubmit` succeeded, if given. */
  children?: (close: () => void) => ReactNode;
}) {
  const { open, setOpen, trigger, hydrated, onCloseAutoFocus } = useDialog();
  const [state, setState] = useState<MutationState>({ kind: "idle" });
  const [done, setDone] = useState(false);
  const statusId = useId();
  const pending = state.kind === "pending";

  function close() {
    setOpen(false);
    setState({ kind: "idle" });
    setDone(false);
    onClosed?.();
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
          setDone(false);
          setOpen(true);
        }}
      >
        {triggerLabel}
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(next) => (pending ? undefined : next ? setOpen(true) : close())}
        title={title}
        description={description}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {done && children ? (
          <div className="mt-4">{children(close)}</div>
        ) : (
          <form
            className="mt-4 space-y-4"
            aria-describedby={statusId}
            onSubmit={(event) => {
              event.preventDefault();
              if (pending) return;
              const password = String(new FormData(event.currentTarget).get("password") ?? "");
              setState({ kind: "pending" });
              void onSubmit(password).then((failure) => {
                if (failure) {
                  setState({ kind: "error", message: failure });
                  return;
                }
                setState({ kind: "idle" });
                if (children) setDone(true);
                else close();
              });
            }}
          >
            <PasswordField />
            <MutationStatus id={statusId} state={state} />
            <DialogButtons
              pending={pending}
              label={submitLabel}
              onCancel={close}
              destructive={destructive ?? false}
            />
          </form>
        )}
      </FormDialog>
    </>
  );
}

function NewBackupCodesDialog({ onCreated }: { onCreated: () => void }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  return (
    <PasswordDialog
      triggerLabel="New backup codes"
      title="New backup codes"
      description="Your old backup codes stop working."
      submitLabel="Create codes"
      onSubmit={async (password) => {
        const result = await createNewBackupCodes(password);
        if (!result.ok) return twoFactorSettingsFailure(result.failure);
        setCodes(result.data.backupCodes);
        return null;
      }}
      onClosed={() => {
        // The old codes stopped working as soon as the new ones were made, even if the dialog
        // was closed before "Done".
        if (codes) {
          setCodes(null);
          onCreated();
        }
      }}
    >
      {(close) => (codes ? <BackupCodes codes={codes} onDone={close} /> : null)}
    </PasswordDialog>
  );
}

function TurnOffDialog({ onTurnedOff }: { onTurnedOff: () => void }) {
  return (
    <PasswordDialog
      triggerLabel="Turn off"
      title="Turn off two-factor sign-in"
      description="Signing in will need only your password. Your backup codes and remembered devices stop working."
      submitLabel="Turn off"
      destructive
      onSubmit={async (password) => {
        const result = await turnOffTwoFactor(password);
        if (!result.ok) return twoFactorSettingsFailure(result.failure);
        onTurnedOff();
        return null;
      }}
    />
  );
}
