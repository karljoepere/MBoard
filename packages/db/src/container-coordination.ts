const conclusivelyRejectedContainerErrors = new Set([
  "unauthorized",
  "forbidden",
  "request_rejected",
  "rate_limited",
  "local_quota_exhausted",
  "container_required"
]);

export function containerUncertaintyUpdate(input: {
  errorCode: string | null;
  reconcileOnly: boolean;
  inspectionCompleted: boolean;
}): string | null | undefined {
  if (input.errorCode === "container_creation_uncertain") return input.errorCode;
  if (input.reconcileOnly) {
    return input.inspectionCompleted && input.errorCode === "container_required" ? null : undefined;
  }
  return input.errorCode && conclusivelyRejectedContainerErrors.has(input.errorCode)
    ? null
    : undefined;
}
