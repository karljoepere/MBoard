import "server-only";

import { prepareStorageDirectory } from "@mboard/integrations";

import { getServerEnvironment } from "./env";

/** Startup validation: a misconfigured storage directory stops the server instead of failing later. */
export async function prepareAttachmentStorage(): Promise<void> {
  await prepareStorageDirectory(getServerEnvironment().storageDirectory);
}
