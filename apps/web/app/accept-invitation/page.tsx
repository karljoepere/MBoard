import { AuthShell } from "@/components/auth-shell";
import { InvitationRegistrationForm } from "@/components/invitation-registration-form";
import { emailIsCaptured, getServerEnvironment } from "@/lib/server/env";

export default async function AcceptInvitationPage({
  searchParams
}: {
  searchParams: Promise<{ email?: string; token?: string }>;
}) {
  const { email = "", token = "" } = await searchParams;
  const validShape = email.includes("@") && token.length >= 40;
  return (
    <AuthShell
      title="Accept invitation"
      description="Create your account for the exact email address invited by an administrator."
    >
      {validShape ? (
        <InvitationRegistrationForm
          email={email.trim().toLowerCase()}
          token={token}
          emailCapture={emailIsCaptured(getServerEnvironment())}
        />
      ) : (
        <p role="alert" className="text-sm text-danger">
          This invitation link is incomplete.
        </p>
      )}
    </AuthShell>
  );
}
