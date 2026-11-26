"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

type SessionItem = {
  token: string;
  userAgent?: string | null | undefined;
  expiresAt: Date | string;
};

export function SessionManager() {
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [error, setError] = useState<string>();
  useEffect(() => {
    void authClient.listSessions().then((result) => {
      if (result.data) setSessions(result.data);
      else setError("Sessions could not be loaded.");
    });
  }, []);
  return (
    <div>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      {sessions.length === 0 ? (
        <p className="text-sm text-muted">Loading active sessions…</p>
      ) : (
        <ul className="space-y-2">
          {sessions.map((session) => (
            <li
              key={session.token}
              className="flex flex-col gap-2 rounded-xl border border-border p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <p>{session.userAgent ?? "Unknown client"}</p>
                <p className="text-xs text-muted">
                  Expires{" "}
                  {new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" }).format(
                    new Date(session.expiresAt)
                  )}
                </p>
              </div>
              <Button
                variant="outline"
                type="button"
                onClick={async () => {
                  await authClient.revokeSession({ token: session.token });
                  setSessions((current) => current.filter((item) => item.token !== session.token));
                }}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
