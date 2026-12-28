import { accessRepository, changeAccess } from "@/lib/server/user-access";

type Context = { params: Promise<{ userId: string }> };

/** Gives a withdrawn access back. Guest links stay revoked and BMW needs a new sign-in. */
export function POST(request: Request, context: Context): Promise<Response> {
  return changeAccess(request, context, (userId, administratorId) =>
    accessRepository.restore({ userId }, administratorId)
  );
}
