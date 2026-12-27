/**
 * Settings › BMW CarData wording: every stored state and code as a sentence that says what happens
 * next (M12f). A raw code never reaches the page; the server log has it.
 */
import { formatAbsoluteTime } from "./time-format";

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

/** The connection's car, or the last one after a disconnect. */
export function connectionCarText(vehicle: { model: string; linked: boolean } | null): string {
  if (!vehicle) return "No car linked yet";
  return vehicle.linked ? vehicle.model : `Last used with ${vehicle.model}`;
}

const STREAM_TEXT: Record<StreamStatus, string> = {
  stopped: "Live updates are off.",
  connecting: "Live updates are starting.",
  connected: "Live updates are starting.",
  subscribed: "Live updates are on.",
  backoff: "Live updates are interrupted and start again automatically.",
  authorization_failed: "Live updates need a new sign-in.",
  error: "Live updates are interrupted and start again automatically."
};

const STATUS_TEXT: Record<Exclude<ConnectionStatus, "ready">, string> = {
  disabled: "This connection is turned off.",
  authorization_pending: "The BMW sign-in was started but isn't finished.",
  mapping_required: "Signed in to BMW. Choose the car to finish.",
  reauthorization_required: "BMW needs you to sign in again.",
  disconnected: "Disconnected. Recorded history is kept.",
  error: "This connection has a problem."
};

/** "Connected. Live updates are on." or what the connection needs instead. */
export function connectionStateText(status: string, streamStatus: string): string {
  if (status === "ready")
    return `Connected. ${STREAM_TEXT[streamStatus as StreamStatus] ?? "The state of the live updates isn't known."}`;
  return (
    STATUS_TEXT[status as Exclude<ConnectionStatus, "ready">] ??
    "The state of this connection isn't known."
  );
}

const START = "Use “Start personal authorization” to sign in again.";
const RETRYING = "BMW didn't answer; retrying automatically.";

/** Why BMW needs a new sign-in. Anything else is worded as a refused sign-in. */
const SIGN_IN_REASONS: Record<string, string> = {
  account_mismatch: "BMW answered for another BMW account.",
  stream_login_refused: "BMW refused the live updates, also right after renewing the sign-in.",
  stream_authorization_failed: "BMW refused the live updates.",
  stream_subscription_refused:
    "BMW refused the live updates for this car. Check in your BMW account that CarData is still active for it."
};

/** What went wrong with a connection that is still signed in. */
const PROBLEMS: Record<string, ConnectionNotice> = {
  provider_unavailable: { text: RETRYING, action: false },
  invalid_response: { text: RETRYING, action: false },
  stream_error: { text: RETRYING, action: false },
  token_refresh_failing: {
    text: "BMW hasn't renewed the sign-in yet; retrying automatically.",
    action: false
  },
  rate_limited: { text: "BMW asked MBoard to wait; retrying automatically.", action: false },
  local_quota_exhausted: {
    text: "BMW's daily request limit is used up; the sync runs when the next day starts at midnight UTC.",
    action: false
  },
  stream_wrong_vehicle: {
    text: "BMW sent data for another car. MBoard didn't store it and reconnects automatically.",
    action: false
  },
  forbidden: {
    text: "BMW refused a request for this car's data. If this stays, disconnect the car and sign in again.",
    action: true
  },
  request_rejected: {
    text: "BMW refused a request for this car's data. If this stays, disconnect the car and sign in again.",
    action: true
  },
  credentials_unreadable: {
    text: `The saved BMW sign-in can't be read with the server's current encryption key. Restore the key, or: ${START}`,
    action: true
  },
  personal_owner_not_allowed: {
    text: "The server's BMW settings belong to another account.",
    action: true
  },
  personal_provider_disabled: {
    text: "BMW CarData is turned off in the server's settings.",
    action: true
  },
  personal_provider_configuration_missing: {
    text: "The server's BMW settings are incomplete.",
    action: true
  },
  personal_mapping_incomplete: {
    text: "The car's link to BMW is incomplete. Disconnect it and sign in again.",
    action: true
  },
  worker_scope_unavailable: {
    text: "The car's VIN no longer matches the linked one. Correct it in My Garage, or disconnect and sign in again.",
    action: true
  }
};

export type ConnectionNotice = {
  text: string;
  /** `false`: nothing to do, MBoard goes on by itself. */
  action: boolean;
};

/** The line below the state, from the last error; `null` when the state already says it all. */
export function connectionNotice(connection: {
  status: string;
  lastErrorCode: string | null;
}): ConnectionNotice | null {
  const { status, lastErrorCode: code } = connection;
  switch (status) {
    case "ready":
      if (!code) return null;
      return (
        PROBLEMS[code] ?? {
          text: "The last update didn't work; retrying automatically.",
          action: false
        }
      );
    case "reauthorization_required":
      return {
        text: `${(code && SIGN_IN_REASONS[code]) || "BMW no longer accepts the saved sign-in."} ${START}`,
        action: true
      };
    case "authorization_pending":
      return {
        text: "Use “Start personal authorization” to try again, or disconnect.",
        action: true
      };
    case "mapping_required":
      return code === "container_creation_uncertain"
        ? {
            text: "BMW may have created a data container without confirming it. Link the car without allowing another one; MBoard then looks for it first.",
            action: true
          }
        : null;
    default:
      return null;
  }
}

/** After "Sync now": with BMW's daily limit used up, the Tallinn time from which it can run. */
export function syncRequestedText(delayedUntil: string | null): string {
  return delayedUntil
    ? `Sync requested. BMW's daily limit is used up, so it runs after ${formatAbsoluteTime(delayedUntil).slice(-5)}.`
    : "Sync requested.";
}
