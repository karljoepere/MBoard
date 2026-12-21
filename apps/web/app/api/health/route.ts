import { NextResponse } from "next/server";

import { database } from "@/lib/server/database";
import { HEALTH_HEADERS, healthAnswer } from "@/lib/server/health";

// The only unauthenticated API route besides /api/auth (M12a): no session, no owner data.
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  const answer = await healthAnswer(() => database.pool.query("select 1"));
  return NextResponse.json(answer.body, { status: answer.status, headers: HEALTH_HEADERS });
}
