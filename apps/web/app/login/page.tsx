import { redirect } from "next/navigation";

import { AuthShell } from "@/components/auth-shell";
import { LoginForm } from "@/components/login-form";
import { currentPrincipal } from "@/lib/server/session";

export default async function LoginPage() {
  if (await currentPrincipal()) redirect("/");
  return (
    <AuthShell title="Sign in" description="Private, invite-only access to your own garage.">
      <LoginForm />
    </AuthShell>
  );
}
