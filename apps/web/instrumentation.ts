import type { Instrumentation } from "next";

/**
 * Runs once when a Next.js server instance starts, before it handles requests: validates the
 * server environment (including the private attachment storage directory, which must lie
 * outside everything Next serves) and prepares that directory with owner-only permissions.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { reduceConsoleErrors } = await import("./lib/server/log");
  if (process.env.NODE_ENV === "production") reduceConsoleErrors();
  const { prepareAttachmentStorage } = await import("./lib/server/storage-startup");
  await prepareAttachmentStorage();
}

/**
 * An error no route or page handled (M12g): its code, the route's pattern and Next.js's digest,
 * which the error page shows. Never the message, the address or the headers of the request.
 */
export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { errorCode } = await import("./lib/server/log");
  const { digest } = error as { digest?: unknown };
  console.error(
    `[mboard] request.unhandled code=${errorCode(error)} route=${context.routePath} type=${context.routeType}` +
      (typeof digest === "string" && /^[A-Za-z0-9@;_-]{1,60}$/.test(digest)
        ? ` digest=${digest}`
        : "")
  );
};
