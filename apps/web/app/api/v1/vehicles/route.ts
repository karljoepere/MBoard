import {
  apiError,
  duplicateVin,
  invalidRequest,
  rejectUntrustedMutationOrigin
} from "@/lib/server/api";
import { currentPrincipal } from "@/lib/server/session";
import { vehicleService } from "@/lib/server/services";
import { vehicleWriteSchema } from "@/lib/server/validation";

export async function GET(request: Request): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  const includeArchived = new URL(request.url).searchParams.get("includeArchived") === "true";
  return Response.json({ data: await vehicleService.list(principal, includeArchived) });
}

export async function POST(request: Request): Promise<Response> {
  const principal = await currentPrincipal();
  if (!principal) return apiError(401, "unauthorized", "Sign in is required.");
  const originRejection = rejectUntrustedMutationOrigin(request);
  if (originRejection) return originRejection;
  try {
    const input = vehicleWriteSchema.parse(await request.json());
    return Response.json({ data: await vehicleService.create(principal, input) }, { status: 201 });
  } catch (error) {
    return duplicateVin(error) ?? invalidRequest(error);
  }
}
