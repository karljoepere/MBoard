"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { fieldClassName } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { INVITATION_DAYS, INVITATION_HOURS } from "@/lib/invitation-rules";

type Invitation = {
  id: string;
  email: string;
  expiresAt: string;
  revokedAt: string | null;
  consumedAt: string | null;
  createdAt: string;
};

export function InvitationManager({ invitations }: { invitations: Invitation[] }) {
  const router = useRouter();
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  return (
    <Card>
      <CardHeader>
        <div>
          <h2 className="text-lg font-semibold">Invitations</h2>
          <p className="mt-1 text-sm text-muted">
            Invite someone by email. The link is shown only once and expires after {INVITATION_DAYS}{" "}
            days.
          </p>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="flex flex-col gap-3 @md:flex-row @md:items-end"
          onSubmit={async (event) => {
            event.preventDefault();
            // React clears the event's currentTarget before the request below has finished.
            const formElement = event.currentTarget;
            setPending(true);
            setError(undefined);
            setUrl(undefined);
            const form = new FormData(formElement);
            const response = await fetch("/api/v1/invitations", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                email: String(form.get("email") ?? ""),
                expiresInHours: INVITATION_HOURS
              })
            });
            const body = (await response.json()) as { data?: { invitationUrl: string } };
            setPending(false);
            if (!response.ok || !body.data) {
              setError("Invitation could not be issued.");
              return;
            }
            setUrl(body.data.invitationUrl);
            formElement.reset();
            router.refresh();
          }}
        >
          <label className="flex-1 text-sm font-medium">
            Recipient email
            <input className={fieldClassName} name="email" type="email" required />
          </label>
          <Button type="submit" disabled={pending}>
            {pending ? "Issuing…" : `Issue ${INVITATION_DAYS}-day invitation`}
          </Button>
        </form>
        {url ? (
          <div role="status" className="rounded-xl border border-accent/30 p-3 text-sm">
            <p className="font-semibold">Copy this link now</p>
            <p className="mt-1 break-all text-muted">{url}</p>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <ul className="divide-y divide-border rounded-xl border border-border">
          {invitations.map((invitation) => {
            const status = invitation.consumedAt
              ? "Used"
              : invitation.revokedAt
                ? "Revoked"
                : new Date(invitation.expiresAt) <= new Date()
                  ? "Expired"
                  : "Active";
            return (
              <li
                key={invitation.id}
                className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
              >
                <span>{invitation.email}</span>
                <span className="text-muted">{status}</span>
                {status === "Active" ? (
                  <Button
                    variant="outline"
                    type="button"
                    onClick={async () => {
                      setPending(true);
                      await fetch(`/api/v1/invitations/${invitation.id}/revoke`, {
                        method: "POST"
                      });
                      setPending(false);
                      router.refresh();
                    }}
                  >
                    Revoke
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
