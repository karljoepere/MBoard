export type BmwApiError = { code?: string; message?: string } | undefined;

/** The API's own sentence; the code stays in the response and the server log (M12f). */
export function bmwActionErrorText(error: BmwApiError): string {
  return error?.message?.trim() || "The BMW action could not be completed.";
}
