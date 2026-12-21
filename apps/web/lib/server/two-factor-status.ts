import "server-only";

import { TwoFactorRepository } from "@mboard/db";

import { auth } from "../auth";
import { database } from "./database";

const twoFactor = new TwoFactorRepository(database.db);

/** What Settings › Account shows about two-factor sign-in: never a code, only how many are left. */
export type TwoFactorStatus = {
  enabled: boolean;
  /** Unused backup codes; `null` when they can't be read (for example after a secret change). */
  backupCodesRemaining: number | null;
};

export async function twoFactorStatus(userId: string): Promise<TwoFactorStatus> {
  const state = await twoFactor.state(userId);
  if (!state.enabled) return { enabled: false, backupCodesRemaining: null };
  // The codes are decrypted on the server and only counted; they never reach the browser.
  const codes = await auth.api
    .viewBackupCodes({ body: { userId } })
    .then((result) => result.backupCodes.length)
    .catch(() => null);
  return { enabled: true, backupCodesRemaining: codes };
}
