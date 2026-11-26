import Link from "next/link";

import { Brand } from "@/components/brand";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4">
      <div className="max-w-md text-center">
        <Brand className="justify-center" />
        <p className="mt-10 text-sm font-semibold uppercase tracking-[0.18em] text-accent">404</p>
        <h1 className="mt-3 text-3xl font-bold">Route not found</h1>
        <p className="mt-3 text-muted">This page is not part of the approved MBoard navigation.</p>
        <Link
          href="/"
          className="mt-6 inline-flex min-h-11 items-center rounded-xl bg-primary px-5 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Return to Overview
        </Link>
      </div>
    </main>
  );
}
