/**
 * Settings › BMW CarData wording (M12c): plain labels instead of the stored status values.
 */
type ConnectionStatus =
  | "disabled"
  | "authorization_pending"
  | "mapping_required"
  | "ready"
  | "reauthorization_required"
  | "disconnected"
  | "error";

type StreamStatus =
  | "stopped"
  | "connecting"
  | "connected"
  | "subscribed"
  | "backoff"
  | "authorization_failed"
  | "error";

/** "Synthetic mock" for the mock connection (development and test only), else "BMW CarData". */
export function connectionTitle(providerMode: "mock" | "personal"): string {
  return providerMode === "mock" ? "Synthetic mock" : "BMW CarData";
}

const STATUS_TEXT: Record<ConnectionStatus, string> = {
  disabled: "Turned off",
  authorization_pending: "Waiting for BMW sign-in",
  mapping_required: "Vehicle not confirmed yet",
  ready: "Connected",
  reauthorization_required: "Sign in to BMW again",
  disconnected: "Disconnected",
  error: "Connection error"
};

const STREAM_TEXT: Record<StreamStatus, string> = {
  stopped: "live updates stopped",
  connecting: "live updates connecting",
  connected: "live updates connecting",
  subscribed: "live updates on",
  backoff: "live updates retrying",
  authorization_failed: "live updates need a new sign-in",
  error: "live updates failed"
};

/**
 * "Connected · live updates on". A disconnected connection names only that; an unknown stored
 * value is shown as it is rather than hidden.
 */
export function connectionStateText(status: string, streamStatus: string): string {
  const state = STATUS_TEXT[status as ConnectionStatus] ?? status;
  if (status === "disconnected") return state;
  const stream = STREAM_TEXT[streamStatus as StreamStatus] ?? `stream ${streamStatus}`;
  return `${state} · ${stream}`;
}
