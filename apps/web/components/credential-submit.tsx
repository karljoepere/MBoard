"use client";

import { Button } from "@/components/ui/button";

/**
 * The submit button of a form with a password or an address. It stays disabled until the page's
 * script runs, so an early click or Enter never submits the fields by itself (the forms also say
 * `method="post"`, so that even then nothing would end up in the address bar). If the script never
 * loads, a line that appears after 8 s by CSS alone says what to do.
 */
export function CredentialSubmit({
  hydrated,
  pending,
  disabled = false,
  label,
  pendingLabel,
  loadingTestId = "form-loading"
}: {
  hydrated: boolean;
  pending: boolean;
  disabled?: boolean;
  label: string;
  pendingLabel: string;
  loadingTestId?: string;
}) {
  return (
    <>
      <Button className="w-full" type="submit" disabled={pending || disabled || !hydrated}>
        {pending ? pendingLabel : label}
      </Button>
      {hydrated ? null : (
        // Server-rendered only and removed by hydration.
        <p className="invisible animate-reveal-late text-sm text-muted" data-testid={loadingTestId}>
          Still loading. If the button stays grey, reload the page.
        </p>
      )}
    </>
  );
}
