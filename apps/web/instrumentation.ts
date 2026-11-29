/**
 * Runs once when a Next.js server instance starts, before it handles requests: validates the
 * server environment (including the private attachment storage directory, which must lie
 * outside everything Next serves) and prepares that directory with owner-only permissions.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { prepareAttachmentStorage } = await import("./lib/server/storage-startup");
  await prepareAttachmentStorage();
}
