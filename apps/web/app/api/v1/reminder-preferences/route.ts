import { z } from "zod";

import { guardRoute, parseBody, privateJson } from "@/lib/server/maintenance-routes";
import { reminderSettingsRepository } from "@/lib/server/services";

const noParams = { params: Promise.resolve({}) };

const changesSchema = z
  .strictObject({
    maintenance: z.boolean().optional(),
    deadlines: z.boolean().optional(),
    bmw: z.boolean().optional()
  })
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
    message: "Name at least one reminder type."
  });

/** The signed-in user's own email reminder switches (M12d). */
export async function GET(request: Request): Promise<Response> {
  const guard = await guardRoute(request, noParams, { mutation: false });
  if (!guard.ok) return guard.response;
  return privateJson({
    data: await reminderSettingsRepository.preferences(guard.principal.userId)
  });
}

export async function PATCH(request: Request): Promise<Response> {
  const guard = await guardRoute(request, noParams, { mutation: true });
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, changesSchema);
  if (!body.ok) return body.response;
  const { maintenance, deadlines, bmw } = body.data;
  const changes = {
    ...(maintenance === undefined ? {} : { maintenance }),
    ...(deadlines === undefined ? {} : { deadlines }),
    ...(bmw === undefined ? {} : { bmw })
  };
  return privateJson({
    data: await reminderSettingsRepository.update(guard.principal.userId, changes)
  });
}
