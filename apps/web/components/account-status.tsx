"use client";

import { LogOut } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { authClient } from "@/lib/auth-client";

export function AccountStatus({ email }: { email: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  return (
    <div className="mt-3 border-t border-border/70 pt-3">
      <p className="truncate px-3 text-xs text-muted" title={email}>
        {email}
      </p>
      <button
        type="button"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          await authClient.signOut();
          router.push("/login");
          router.refresh();
        }}
        className="mt-1 flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-sm font-medium text-muted hover:bg-white/[0.04] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
      >
        <LogOut className="size-5" aria-hidden="true" />
        {pending ? "Signing out…" : "Sign out"}
      </button>
    </div>
  );
}
