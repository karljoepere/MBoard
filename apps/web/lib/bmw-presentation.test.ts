import { describe, expect, it } from "vitest";

import { connectionStateText, connectionTitle } from "./bmw-presentation";

describe("BMW CarData settings wording (M12c)", () => {
  it("names the connection without developer terms", () => {
    expect(connectionTitle("personal")).toBe("BMW CarData");
    expect(connectionTitle("mock")).toBe("Synthetic mock");
    expect(connectionTitle("mock")).not.toMatch(/determin/i);
  });

  it("states the connection and the live updates in plain words", () => {
    expect(connectionStateText("ready", "subscribed")).toBe("Connected · live updates on");
    expect(connectionStateText("ready", "stopped")).toBe("Connected · live updates stopped");
    expect(connectionStateText("reauthorization_required", "authorization_failed")).toBe(
      "Sign in to BMW again · live updates need a new sign-in"
    );
    expect(connectionStateText("disconnected", "stopped")).toBe("Disconnected");
    expect(connectionStateText("something_new", "other")).toBe("something_new · stream other");
  });
});
