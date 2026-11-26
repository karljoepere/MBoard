import { AuthShell } from "@/components/auth-shell";
import { ResetPasswordForm } from "@/components/password-reset-forms";

export default async function ResetPasswordPage({
  searchParams
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token = "" } = await searchParams;
  return (
    <AuthShell
      title="Choose a new password"
      description="Using this link revokes existing sessions after the password changes."
    >
      <ResetPasswordForm token={token} />
    </AuthShell>
  );
}
