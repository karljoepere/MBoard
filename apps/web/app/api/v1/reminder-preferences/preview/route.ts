import { REMINDER_PREVIEWS_PER_DAY } from "@mboard/domain";

import { apiError, privateJson } from "@/lib/server/api";
import { guardRoute } from "@/lib/server/maintenance-routes";
import { sendReminderPreview } from "@/lib/server/reminder-preview";

/** Emails the signed-in user their own reminders as they look today; takes no input. */
export async function POST(request: Request): Promise<Response> {
  const guard = await guardRoute(request, { params: Promise.resolve({}) }, { mutation: true });
  if (!guard.ok) return guard.response;
  const result = await sendReminderPreview(guard.principal);
  if (result.ok) return privateJson({ data: { empty: result.empty } });
  return result.error === "limit"
    ? apiError(
        429,
        "preview_limit",
        `You can send ${REMINDER_PREVIEWS_PER_DAY} previews a day. Try again tomorrow.`
      )
    : apiError(502, "delivery_failed", "The preview could not be sent. Try again later.");
}
