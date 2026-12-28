import { InvitationRepository } from "@mboard/db";
import { notFound } from "next/navigation";

import { InvitationManager } from "@/components/invitation-manager";
import { SettingsSectionPage } from "@/components/settings/settings-shell";
import { UserAccessButton } from "@/components/settings/user-access";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { administrationOverview } from "@/lib/server/administration";
import { database } from "@/lib/server/database";
import { requirePrincipal } from "@/lib/server/session";
import { dataAlarmStatusLine } from "@/lib/data-alarm-presentation";
import { remindersStatusLine } from "@/lib/reminders-presentation";
import {
  backupStatusLine,
  diskStatusLine,
  formatDiskSpace,
  roleLabel,
  roundedMegabytes,
  workerStatusLine
} from "@/lib/settings-presentation";
import { formatAbsoluteTime, formatCalendarDay } from "@/lib/time-format";

/** Operational metadata only: never another owner's vehicles, records or files. */
export default async function AdministrationPage() {
  const principal = await requirePrincipal();
  const overview = await administrationOverview(principal);
  // A member sees exactly what an unknown address shows.
  if (!overview) notFound();
  const invitations = (await new InvitationRepository(database.db).listForAdministration()).map(
    (invitation) => ({
      ...invitation,
      expiresAt: invitation.expiresAt.toISOString(),
      revokedAt: invitation.revokedAt?.toISOString() ?? null,
      consumedAt: invitation.consumedAt?.toISOString() ?? null,
      createdAt: invitation.createdAt.toISOString()
    })
  );
  const { users, health } = overview;
  const backup = health.backup
    ? backupStatusLine(health.backup, new Date())
    : { text: "Status unavailable", tone: "danger" as const };
  // Rendered on the server per request; "seen 20 s ago" is the age at that moment.
  const worker = health.worker
    ? workerStatusLine(health.worker.lastSeenAt, new Date())
    : { text: "Status unavailable", tone: "danger" as const };
  const reminders = health.reminders
    ? remindersStatusLine(health.reminders, new Date())
    : { text: "Status unavailable", tone: "danger" as const };
  const dataAlarm = health.dataAlarm
    ? dataAlarmStatusLine(health.dataAlarm, new Date())
    : { text: "Status unavailable", tone: "danger" as const, detail: null };
  const disk = diskStatusLine(health.freeDiskBytes, health.totalDiskBytes);
  const healthRows: Array<{
    label: string;
    value: string;
    detail?: string | null;
    tone?: "normal" | "danger";
  }> = [
    {
      label: "Database",
      value: health.database.reachable ? "Reachable" : "Not reachable",
      detail: health.database.latestMigration
    },
    {
      label: "File storage",
      value: disk.text,
      detail: `${formatDiskSpace(health.storedBytes)} stored`,
      tone: disk.tone
    },
    { label: "Email delivery", value: health.email },
    { label: "Backups", value: backup.text, tone: backup.tone },
    {
      label: "Worker",
      value: worker.text,
      detail: health.worker?.version ? `Version ${health.worker.version}` : null,
      tone: worker.tone
    },
    { label: "Reminder emails", value: reminders.text, tone: reminders.tone },
    {
      label: "Data alarm",
      value: dataAlarm.text,
      detail: dataAlarm.detail,
      tone: dataAlarm.tone
    }
  ];
  return (
    <SettingsSectionPage current="admin" role={principal.role}>
      <div className="space-y-4">
        <Card aria-labelledby="users-heading">
          <CardHeader className="pb-3">
            <h2 id="users-heading" className="text-lg font-semibold">
              Users
            </h2>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border rounded-xl border border-border">
              {users.map((user) => (
                <li key={user.id} className="space-y-1 p-3 text-sm" data-testid="admin-user">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="break-all font-medium">{user.email}</span>
                    <span className="text-muted">
                      {roleLabel(user.role)} · {user.status}
                    </span>
                  </div>
                  <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                    <div className="flex gap-1">
                      <dt>Joined</dt>
                      <dd>{formatCalendarDay(user.joinedAt)}</dd>
                    </div>
                    {user.lastSignInAt ? (
                      <div className="flex gap-1">
                        <dt>Last sign-in</dt>
                        <dd>{formatAbsoluteTime(user.lastSignInAt)}</dd>
                      </div>
                    ) : (
                      <div>
                        <dt className="sr-only">Sessions</dt>
                        <dd>No active session</dd>
                      </div>
                    )}
                    <div className="flex gap-1">
                      <dt>Storage</dt>
                      <dd>{roundedMegabytes(user.storedBytes)}</dd>
                    </div>
                  </dl>
                  {user.id !== principal.userId && user.status !== "Pending" ? (
                    <div className="pt-2">
                      <UserAccessButton
                        // A new button after the change, so the other dialog starts closed.
                        key={user.status}
                        userId={user.id}
                        email={user.email}
                        change={user.status === "Admitted" ? "withdraw" : "restore"}
                      />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
        <InvitationManager invitations={invitations} />
        <Card aria-labelledby="health-heading">
          <CardHeader className="pb-3">
            <h2 id="health-heading" className="text-lg font-semibold">
              Health
            </h2>
          </CardHeader>
          <CardContent>
            <dl className="divide-y divide-border rounded-xl border border-border text-sm">
              {healthRows.map(({ label, value, detail, tone }) => (
                <div
                  key={label}
                  className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 p-3"
                  data-testid={`health-${label.toLowerCase().replaceAll(" ", "-")}`}
                >
                  <dt className="font-medium">{label}</dt>
                  <dd
                    className={`min-w-0 break-words text-right ${tone === "danger" ? "text-danger" : "text-muted"}`}
                  >
                    {value}
                    {detail ? <span className="block text-xs">{detail}</span> : null}
                  </dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      </div>
    </SettingsSectionPage>
  );
}
