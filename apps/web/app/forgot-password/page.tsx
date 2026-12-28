import { connection } from "next/server";

import { AuthShell } from "@/components/auth-shell";
import { RequestPasswordResetForm } from "@/components/password-reset-forms";
import { emailIsCaptured, getServerEnvironment } from "@/lib/server/env";

export default async function ForgotPasswordPage() {
  // Rendered per request, like every page: the environment isn't there when the image is built.
  await connection();
  return (
    <AuthShell
      title="Reset password"
      description="Request a time-limited reset link. Responses do not reveal whether an account exists."
    >
      <RequestPasswordResetForm emailCapture={emailIsCaptured(getServerEnvironment())} />
    </AuthShell>
  );
}
