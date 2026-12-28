import { afterEach } from "vitest";

import { NonLocalNetworkError, installNetworkGuard, takeRefusedHosts } from "./local-network";

installNetworkGuard();

afterEach(() => {
  const [host] = takeRefusedHosts();
  if (host !== undefined) throw new NonLocalNetworkError(host);
});
