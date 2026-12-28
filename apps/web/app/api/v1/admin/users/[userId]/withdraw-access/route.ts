import { accessRepository, changeAccess } from "@/lib/server/user-access";

type Context = { params: Promise<{ userId: string }> };

/**
 * Withdraws a person's access (M12g, ADR-031): signed out everywhere, guest links revoked, BMW
 * signed out; their data stays. Answers how many of each there were.
 */
export function POST(request: Request, context: Context): Promise<Response> {
  return changeAccess(request, context, (userId, administratorId) =>
    accessRepository.withdraw({ userId }, administratorId)
  );
}
