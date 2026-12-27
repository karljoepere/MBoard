import { describe, expect, it } from "vitest";

import {
  connectionCarText,
  connectionNotice,
  connectionStateText,
  connectionTitle,
  syncRequestedText
} from "./bmw-presentation";

const STATUSES = [
  "disabled",
  "authorization_pending",
  "mapping_required",
  "ready",
  "reauthorization_required",
  "disconnected",
  "error",
  "something_new"
];
const STREAMS = [
  "stopped",
  "connecting",
  "connected",
  "subscribed",
  "backoff",
  "authorization_failed",
  "error",
  "something_new"
];
/** Everything the worker and the web store as a connection's last error, older releases included. */
const CODES = [
  "account_mismatch",
  "connection_lease_lost",
  "container_creation_uncertain",
  "credentials_unreadable",
  "forbidden",
  "invalid_grant",
  "invalid_response",
  "local_quota_exhausted",
  "personal_mapping_incomplete",
  "personal_owner_not_allowed",
  "personal_provider_configuration_missing",
  "personal_provider_disabled",
  "provider_unavailable",
  "rate_limited",
  "refresh_operation_busy",
  "refresh_outcome_uncertain",
  "request_rejected",
  "stream_authorization_failed",
  "stream_error",
  "stream_login_refused",
  "stream_subscription_refused",
  "stream_wrong_vehicle",
  "token_refresh_failing",
  "unauthorized",
  "unexpected_worker_error",
  "worker_scope_unavailable",
  "something_new"
];

describe("BMW CarData settings wording (M12c, M12f)", () => {
  it("names the connection and its car", () => {
    expect(connectionTitle("personal")).toBe("BMW CarData");
    expect(connectionTitle("mock")).toBe("Synthetic mock");
    expect(connectionCarText({ model: "330i", linked: true })).toBe("330i");
    expect(connectionCarText({ model: "330i", linked: false })).toBe("Last used with 330i");
    expect(connectionCarText(null)).toBe("No car linked yet");
  });

  it("says every state as a sentence, never as a stored value", () => {
    expect(connectionStateText("ready", "subscribed")).toBe("Connected. Live updates are on.");
    expect(connectionStateText("ready", "stopped")).toBe("Connected. Live updates are off.");
    expect(connectionStateText("reauthorization_required", "authorization_failed")).toBe(
      "BMW needs you to sign in again."
    );
    for (const status of STATUSES)
      for (const stream of STREAMS)
        expect(connectionStateText(status, stream)).toMatch(/^[A-Z][^_]*\.$/);
  });

  it("says every code as a sentence, never as a stored value", () => {
    for (const status of STATUSES)
      for (const lastErrorCode of [...CODES, null]) {
        const notice = connectionNotice({ status, lastErrorCode });
        if (notice) expect(notice.text).toMatch(/^[A-Z][^_]*\.$/);
        if (status === "ready") expect(notice === null).toBe(lastErrorCode === null);
      }
  });

  it("tells a short interruption from something the owner must do", () => {
    expect(connectionNotice({ status: "ready", lastErrorCode: "provider_unavailable" })).toEqual({
      text: "BMW didn't answer; retrying automatically.",
      action: false
    });
    expect(
      connectionNotice({
        status: "reauthorization_required",
        lastErrorCode: "refresh_outcome_uncertain"
      })
    ).toEqual({
      text: "BMW no longer accepts the saved sign-in. Use “Start personal authorization” to sign in again.",
      action: true
    });
    // A deliberate disconnect isn't a problem.
    expect(
      connectionNotice({ status: "disconnected", lastErrorCode: "provider_unavailable" })
    ).toBeNull();
  });

  it("says in Tallinn time when a sync over the daily limit runs, summer time included", () => {
    expect(syncRequestedText(null)).toBe("Sync requested.");
    expect(syncRequestedText("2026-12-28T00:00:00.000Z")).toBe(
      "Sync requested. BMW's daily limit is used up, so it runs after 02:00."
    );
    expect(syncRequestedText("2026-07-28T00:00:00.000Z")).toContain("runs after 03:00.");
  });
});
