import { redactCredentialFields } from "@mboard/integrations";

export type WorkerLog = (
  level: "info" | "error",
  event: string,
  details?: Record<string, unknown>
) => void;

/** One JSON line per event: bounded codes and counts, never a credential, a VIN or a payload. */
export const log: WorkerLog = (level, event, details = {}) => {
  const redacted = redactCredentialFields(details) as Record<string, unknown>;
  process.stdout.write(
    `${JSON.stringify({ level, event, ...redacted, at: new Date().toISOString() })}\n`
  );
};
