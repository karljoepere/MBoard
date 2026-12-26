import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { Brand } from "@/components/brand";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { listCapturedEmails } from "@/lib/server/email";
import { getServerEnvironment } from "@/lib/server/env";

export default async function DevelopmentMailboxPage({
  searchParams
}: {
  searchParams: Promise<{ recipient?: string }>;
}) {
  const environment = getServerEnvironment();
  const host = (await headers()).get("host") ?? "";
  if (
    environment.APP_ENV === "production" ||
    environment.EMAIL_DELIVERY_MODE !== "capture" ||
    !(host.startsWith("localhost:") || host.startsWith("127.0.0.1:"))
  ) {
    notFound();
  }
  const { recipient } = await searchParams;
  const emails = await listCapturedEmails(recipient?.trim().toLowerCase());
  return (
    <main className="mx-auto min-h-dvh max-w-3xl px-4 py-10 sm:px-6">
      <Brand />
      <Card className="mt-8">
        <CardHeader>
          <div>
            <h1 className="text-2xl font-bold">Local email capture</h1>
            <p className="mt-2 text-sm text-muted">
              Development-only copies of the emails MBoard would send. Verification and
              password-reset links contain secrets; do not share them.
            </p>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {emails.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted">
              No captured email.
            </p>
          ) : (
            emails.map((email) => (
              <article key={email.id} className="rounded-xl border border-border p-4">
                <p className="font-semibold">{email.subject}</p>
                <p className="mt-1 text-sm text-muted">To: {email.recipient}</p>
                {email.purpose.startsWith("reminder") && email.bodyText ? (
                  <pre className="mt-3 whitespace-pre-wrap break-words font-sans text-sm">
                    {email.bodyText}
                  </pre>
                ) : null}
                <a
                  className="mt-3 inline-flex min-h-11 items-center text-sm font-semibold text-accent underline"
                  href={email.actionUrl}
                >
                  {email.purpose.startsWith("reminder") ? "Open settings" : "Open secure action"}
                </a>
              </article>
            ))
          )}
        </CardContent>
      </Card>
    </main>
  );
}
