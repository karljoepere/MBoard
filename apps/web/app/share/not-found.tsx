import { Brand } from "@/components/brand";
import { GUEST_NEUTRAL_MESSAGE } from "@/lib/guest-page-rules";

/** The neutral page of `/share`: the same for every reason a link doesn't open. */
export default function ShareNotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 text-center">
      <div>
        <Brand compact className="justify-center" />
        <h1 className="mt-8 text-lg font-semibold">{GUEST_NEUTRAL_MESSAGE}</h1>
      </div>
    </main>
  );
}
