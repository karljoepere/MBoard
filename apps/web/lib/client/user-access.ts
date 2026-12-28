export type AccessChange = { ok: true } | { ok: false; message: string };

/** Withdraws a person's access or gives it back (administrators only, M12g). */
export async function changeUserAccess(
  userId: string,
  change: "withdraw" | "restore"
): Promise<AccessChange> {
  const failed = "The access could not be changed. Try again.";
  try {
    const response = await fetch(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/${change}-access`,
      { method: "POST" }
    );
    if (response.ok) return { ok: true };
    const body = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    return { ok: false, message: body?.error?.message ?? failed };
  } catch {
    return { ok: false, message: "The request could not be sent. Check your connection." };
  }
}
