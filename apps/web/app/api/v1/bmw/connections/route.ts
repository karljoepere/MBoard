import { BmwConnectionInUseError } from "@mboard/domain";

import {
  privateJson,
  rejectUntrustedMutationOrigin,
  apiError,
  invalidRequest
} from "@/lib/server/api";
import { mockBmwConnectionAllowed } from "@/lib/server/bmw-gate";
import { currentPrincipal } from "@/lib/server/session";
import { bmwService } from "@/lib/server/services";
import { z } from "zod";

const mockConnectionSchema = z.object({ vehicleId: z.uuid() }).strict();

export async function GET(): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  return privateJson({ data: await bmwService.list(principal) });
}

export async function POST(request: Request): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  const originRejection = rejectUntrustedMutationOrigin(request);
  if (originRejection) return originRejection;
  try {
    // M12c: the synthetic mock is not offered in production (development and test keep it).
    if (!mockBmwConnectionAllowed())
      return apiError(403, "mock_unavailable", "The synthetic mock is not available here.");
    const { vehicleId } = mockConnectionSchema.parse(await request.json());
    const connection = await bmwService.connectMock(principal, vehicleId);
    if (!connection) return apiError(404, "not_found", "Vehicle not found.");
    await bmwService.requestSync(principal, connection.id, vehicleId);
    return privateJson({ data: connection }, { status: 201 });
  } catch (error) {
    if (error instanceof BmwConnectionInUseError)
      return apiError(409, "bmw_connection_in_use", error.message);
    return invalidRequest(error);
  }
}
