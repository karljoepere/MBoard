import {
  privateJson,
  rejectUntrustedMutationOrigin,
  apiError,
  invalidRequest
} from "@/lib/server/api";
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
    const { vehicleId } = mockConnectionSchema.parse(await request.json());
    const connection = await bmwService.connectMock(principal, vehicleId);
    if (!connection) return apiError(404, "not_found", "Vehicle not found.");
    await bmwService.requestSync(principal, connection.id, vehicleId);
    return privateJson({ data: connection }, { status: 201 });
  } catch (error) {
    return invalidRequest(error);
  }
}
