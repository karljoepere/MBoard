import "server-only";

import { FictionalOverviewProvider } from "@mboard/integrations";

const provider = new FictionalOverviewProvider();

export async function getDemoOverview() {
  const overview = await provider.getOverview("demo-m-car");

  if (overview === null) {
    throw new Error("The fictional demo vehicle is unavailable.");
  }

  return overview;
}
