/**
 * The shared look of MBoard's emails (M12a, M12d): plain text plus simple dark HTML. No image, no
 * tracking and no remote resource; every value is escaped here.
 */
export type EmailContent = { subject: string; text: string; html: string };

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Wraps already-escaped body rows in the page frame; only `title` is escaped here. */
export function emailPage(title: string, rows: readonly string[]): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:24px;background:#0d0f13;color:#e7e9ee;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:16px;line-height:1.5">
<div style="max-width:480px;margin:0 auto">
<p style="margin:0 0 16px;font-weight:600;font-size:18px">MBoard</p>
${rows.join("\n")}
</div>
</body>
</html>`;
}
