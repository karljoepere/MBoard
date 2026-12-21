import { redirect } from "next/navigation";

import { AuthShell } from "@/components/auth-shell";
import { LoginForm } from "@/components/login-form";
import { currentPrincipal } from "@/lib/server/session";

export default async function LoginPage() {
  if (await currentPrincipal()) redirect("/");
  return (
    <AuthShell>
      {/* The form renders its own heading: "Sign in", then "Enter your code" (M12b). */}
      <LoginForm />
    </AuthShell>
  );
}
