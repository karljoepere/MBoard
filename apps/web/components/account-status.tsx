"use client";

import { LogOut } from "lucide-react";
import { useState } from "react";

import { authClient } from "@/lib/auth-client";
import { loadPageAfterAuthChange } from "@/lib/client/full-page-load";

export function AccountStatus({ email }: { email: string }) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    setPending(true);
    setFailed(false);
    const result = await authClient.signOut().catch(() => null);
    if (!result || result.error || !result.data?.success) {
      // Still signed in: say so instead of leaving as if it had worked.
      setPending(false);
      setFailed(true);
      return;
    }
    // "Signing out…" stays until the sign-in page has loaded (M12b follow-up).
    loadPageAfterAuthChange("/login");
  }

  return (
    <div className="mt-3 border-t border-border/70 pt-3">
      <p className="truncate px-3 text-xs text-muted" title={email}>
        {email}
      </p>
      <button
        type="button"
        disabled={pending}
        onClick={() => void signOut()}
        className="mt-1 flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-sm font-medium text-muted hover:bg-white/[0.04] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
      >
        <LogOut className="size-5" aria-hidden="true" />
        {pending ? "Signing out…" : "Sign out"}
      </button>
      {failed ? (
        <p role="alert" className="px-3 pt-1 text-xs text-danger">
          Sign-out failed. You are still signed in; try again.
        </p>
      ) : null}
    </div>
  );
}
