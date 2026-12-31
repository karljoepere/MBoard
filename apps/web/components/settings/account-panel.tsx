"use client";

import type { ReminderPreferences } from "@mboard/domain";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { SessionManager } from "@/components/session-manager";
import { ChangePasswordDialog } from "@/components/settings/change-password-dialog";
import { RemindersCard } from "@/components/settings/reminders-card";
import { TwoFactorCard, type TwoFactorCardStatus } from "@/components/settings/two-factor-card";
import { Card, CardContent, CardHeader } from "@/components/ui/card";

/**
 * Settings › Account: who is signed in, the password, two-factor sign-in (M12b), the email
 * reminders (M12d) and the active sessions.
 */
export function AccountPanel({
  email,
  role,
  twoFactor,
  reminders,
  hasBmwConnection
}: {
  email: string;
  role: string;
  twoFactor: TwoFactorCardStatus;
  reminders: ReminderPreferences;
  hasBmwConnection: boolean;
}) {
  const router = useRouter();
  // Remounting the list after a password or two-factor change reloads it with the new current
  // session.
  const [sessionListVersion, setSessionListVersion] = useState(0);
  const [passwordChanged, setPasswordChanged] = useState(false);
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
                setPasswordChanged(true);
                router.refresh();
              }}
            />
          </div>
          <p role="status" className="text-sm text-success not-empty:mt-4">
            {passwordChanged ? "Password changed. Other sessions were signed out." : null}
          </p>
        </CardContent>
      </Card>
      <TwoFactorCard
        status={twoFactor}
        onSessionsChanged={() => setSessionListVersion((version) => version + 1)}
      />
      <RemindersCard initial={reminders} hasBmwConnection={hasBmwConnection} />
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
