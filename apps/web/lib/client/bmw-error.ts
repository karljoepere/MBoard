export type BmwApiError = { code?: string; message?: string } | undefined;

export function bmwActionErrorText(error: BmwApiError): string {
  const message = error?.message?.trim() || "The BMW action could not be completed.";
  const code = error?.code?.trim();
  return code ? `${message} (${code})` : message;
}
