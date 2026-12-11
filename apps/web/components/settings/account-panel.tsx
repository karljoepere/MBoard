"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { SessionManager } from "@/components/session-manager";
import { ChangePasswordDialog } from "@/components/settings/change-password-dialog";
import { Card, CardContent, CardHeader } from "@/components/ui/card";

/** Settings › Account: who is signed in, the password, and the active sessions. */
export function AccountPanel({ email, role }: { email: string; role: string }) {
  const router = useRouter();
  // Remounting the list after a password change reloads it with the new current session.
  const [sessionListVersion, setSessionListVersion] = useState(0);
  return (
    <div className="space-y-4">
      <Card aria-labelledby="profile-heading">
        <CardHeader className="pb-3">
          <h2 id="profile-heading" className="text-lg font-semibold">
            Profile
          </h2>
        </CardHeader>
        <CardContent>
          <dl className="space-y-2 text-sm">
            <div>
              <dt className="text-muted">Email</dt>
              <dd className="break-all font-medium">{email}</dd>
            </div>
            <div>
              <dt className="text-muted">Role</dt>
              <dd className="font-medium">{role}</dd>
            </div>
          </dl>
          <div className="mt-4">
            <ChangePasswordDialog
              onChanged={() => {
                setSessionListVersion((version) => version + 1);
                router.refresh();
              }}
            />
          </div>
          <p role="status" className="text-sm text-success not-empty:mt-4">
            {sessionListVersion > 0 ? "Password changed. Other sessions were signed out." : null}
          </p>
        </CardContent>
      </Card>
      <Card aria-labelledby="sessions-heading">
        <CardHeader className="pb-3">
          <h2 id="sessions-heading" className="text-lg font-semibold">
            Active sessions
          </h2>
        </CardHeader>
        <CardContent>
          <SessionManager key={sessionListVersion} />
        </CardContent>
      </Card>
    </div>
  );
}
