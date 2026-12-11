"use client";

import { Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { buttonVariants } from "@/components/ui/button";

type ExportState = "idle" | "preparing" | "started" | "in_progress" | "failed";

const POLL_MS = 250;
/** The longest the response can take to start before the page stops waiting for it. */
const GIVE_UP_MS = 60_000;

function outcomeFor(token: string): string | null {
  const prefix = `mboard_export=${token}.`;
  const cookie = document.cookie.split("; ").find((part) => part.startsWith(prefix));
  return cookie?.slice(prefix.length) ?? null;
}

function newToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

/**
 * "Download ZIP": an ordinary download link. The response sets a one-minute cookie with this
 * page's random token, which is how the page learns that the download began (or was refused).
 */
export function ExportDownload() {
  const [state, setState] = useState<ExportState>("idle");
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  function stopWaiting() {
    if (timer.current !== null) clearInterval(timer.current);
    timer.current = null;
  }
  useEffect(() => stopWaiting, []);

  function waitFor(token: string) {
    stopWaiting();
    setState("preparing");
    const startedAt = Date.now();
    timer.current = setInterval(() => {
      const outcome = outcomeFor(token);
      if (outcome === null && Date.now() - startedAt < GIVE_UP_MS) return;
      stopWaiting();
      if (outcome === "ok") setState("started");
      else setState(outcome === "export_in_progress" ? "in_progress" : "failed");
    }, POLL_MS);
  }

  return (
    <div>
      <a
        href="/api/v1/export"
        download
        aria-disabled={state === "preparing" || undefined}
        className={buttonVariants({ variant: "outline" })}
        onClick={(event) => {
          if (state === "preparing") {
            event.preventDefault();
            return;
          }
          const token = newToken();
          // The browser follows the link with the address it has after this handler.
          event.currentTarget.href = `/api/v1/export?started=${token}`;
          waitFor(token);
        }}
      >
        <Download className="size-4" aria-hidden="true" />
        Download ZIP
      </a>
      <div aria-live="polite" className="text-sm text-muted not-empty:mt-2">
        {state === "preparing" ? <p>Preparing your download…</p> : null}
        {state === "started" ? <p>Your download has started.</p> : null}
        {state === "in_progress" ? <p>Your export is already being prepared.</p> : null}
        {state === "failed" ? (
          <p className="text-danger">The export could not be prepared. Try again.</p>
        ) : null}
      </div>
    </div>
  );
}
