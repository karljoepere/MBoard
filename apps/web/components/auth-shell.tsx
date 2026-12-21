import Link from "next/link";

import { Brand } from "@/components/brand";
import { Card, CardContent, CardHeader } from "@/components/ui/card";

export const fieldClassName =
  "mt-1 min-h-11 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

/**
 * The card of the signed-out pages. Without `title` the children render their own heading (the
 * sign-in page changes it for the code step of two-factor sign-in).
 */
export function AuthShell({
  children,
  description,
  title
}: {
  children: React.ReactNode;
  description?: string;
  title?: string;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <Link href="/" aria-label="MBoard home" className="inline-flex">
          <Brand />
        </Link>
        <Card className="mt-8">
          {title ? (
            <CardHeader>
              <div>
                <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
                {description ? (
                  <p className="mt-2 text-sm leading-6 text-muted">{description}</p>
                ) : null}
              </div>
            </CardHeader>
          ) : null}
          <CardContent className={title ? undefined : "pt-5"}>{children}</CardContent>
        </Card>
      </div>
    </main>
  );
}
