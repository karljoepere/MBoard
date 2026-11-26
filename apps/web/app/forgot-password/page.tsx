import { AuthShell } from "@/components/auth-shell";
import { RequestPasswordResetForm } from "@/components/password-reset-forms";

export default function ForgotPasswordPage() {
  return (
    <AuthShell
      title="Reset password"
      description="Request a time-limited reset link. Responses do not reveal whether an account exists."
    >
      <RequestPasswordResetForm />
    </AuthShell>
  );
}
