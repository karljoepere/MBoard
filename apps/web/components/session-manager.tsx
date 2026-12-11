"use client";

import { clientLabel } from "@mboard/domain";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { formatAge } from "@/lib/time-format";
import { cn } from "@/lib/utils";

type SessionItem = {
  token: string;
  userAgent?: string | null | undefined;
  updatedAt: Date | string;
};

type SessionViewState = "loading" | "ready" | "error" | "reauthentication-required";

function isSessionNotFresh(error: { code?: string | undefined } | null): boolean {
  return error?.code === "SESSION_NOT_FRESH";
}

export function SessionManager() {
  const router = useRouter();
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [currentToken, setCurrentToken] = useState<string | null>(null);
  const [viewState, setViewState] = useState<SessionViewState>("loading");
  const [error, setError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [revokingToken, setRevokingToken] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const [now, setNow] = useState(() => new Date());

  const requestSessions = useCallback(
    () => Promise.all([authClient.listSessions(), authClient.getSession()]),
    []
  );

  const applySessions = useCallback((response: Awaited<ReturnType<typeof requestSessions>>) => {
    const [result, current] = response;
    if (result.error) {
      setViewState(isSessionNotFresh(result.error) ? "reauthentication-required" : "error");
      setError(
        isSessionNotFresh(result.error)
          ? "For your security, active sessions can only be viewed after a recent sign-in."
          : "Sessions could not be loaded."
      );
      return;
    }
    setSessions(result.data ?? []);
    setNow(new Date());
    setCurrentToken(current.data?.session.token ?? null);
    setViewState("ready");
  }, []);

  const loadSessions = useCallback(async () => {
    applySessions(await requestSessions());
  }, [applySessions, requestSessions]);

  useEffect(() => {
    let active = true;
    void requestSessions().then((response) => {
      if (active) applySessions(response);
    });
    return () => {
      active = false;
    };
  }, [applySessions, requestSessions]);

  async function signOutForReauthentication() {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutFailed(false);
    setError(undefined);
    const result = await authClient.signOut();
    if (result.error || !result.data?.success) {
      setSigningOut(false);
      setSignOutFailed(true);
      setError("Sign-out failed. Retry before signing in again.");
      return;
    }
    router.replace("/login");
    router.refresh();
  }

  async function revokeSession(token: string) {
    if (revokingToken) return;
    setRevokingToken(token);
    setActionError(undefined);
    const revoked = await authClient.revokeSession({ token });
    if (revoked.error || revoked.data?.status !== true) {
      setRevokingToken(null);
      setActionError("The session could not be revoked. It remains in the list.");
      return;
    }
    if (token === currentToken) {
      router.replace("/login");
      router.refresh();
      return;
    }
    const refreshed = await authClient.listSessions();
    setRevokingToken(null);
    if (refreshed.error) {
      if (refreshed.error.code === "UNAUTHORIZED") {
        router.replace("/login");
        router.refresh();
        return;
      }
      setActionError(
        "The session was revoked, but the active-session list could not be confirmed."
      );
      return;
    }
    setSessions(refreshed.data ?? []);
  }

  if (viewState === "loading")
    return (
      <p role="status" className="text-sm text-muted">
        Loading active sessions…
      </p>
    );

  if (viewState === "reauthentication-required")
    return (
      <div className="space-y-3">
        {/* A session too old for the list is a normal state; only a failed sign-out is an error. */}
        <p role="alert" className={cn("text-sm", signOutFailed ? "text-danger" : "text-muted")}>
          {error}
        </p>
        <p className="text-sm text-muted">
          Sign out, then sign in again to confirm your identity before reviewing active sessions.
        </p>
        <Button
          variant="outline"
          type="button"
          disabled={signingOut}
          onClick={() => void signOutForReauthentication()}
        >
          {signingOut ? "Signing out…" : "Sign out and sign in again"}
        </Button>
      </div>
    );

  if (viewState === "error")
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
        <Button
          variant="outline"
          type="button"
          onClick={() => {
            setViewState("loading");
            setError(undefined);
            setActionError(undefined);
            void loadSessions();
          }}
        >
          Retry
        </Button>
      </div>
    );

  return (
    <div>
      {actionError ? (
        <p role="alert" className="mb-3 text-sm text-danger">
          {actionError}
        </p>
      ) : null}
      {sessions.length === 0 ? (
        <p className="text-sm text-muted">No active sessions were returned.</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {sessions.map((session) => {
            const label = clientLabel(session.userAgent);
            const current = session.token === currentToken;
            return (
              <li
                key={session.token}
                data-testid="session-row"
                title={session.userAgent ?? undefined}
                className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
              >
                <div className="min-w-0">
                  <p className="truncate">{label}</p>
                  {current ? (
                    <p className="text-xs text-success">This device</p>
                  ) : (
                    <p className="text-xs text-muted">{formatAge(session.updatedAt, now)}</p>
                  )}
                </div>
                <Button
                  variant="outline"
                  type="button"
                  className="shrink-0"
                  disabled={revokingToken !== null}
                  aria-label={`Sign out ${current ? "this device" : label}`}
                  onClick={() => void revokeSession(session.token)}
                >
                  {revokingToken === session.token ? "Signing out…" : "Sign out"}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
