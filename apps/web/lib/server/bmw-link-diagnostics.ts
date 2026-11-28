import { BmwProviderError, type BmwContainerCompatibilityDiagnostics } from "@mboard/integrations";
import { ZodError } from "zod";

export type BmwLinkStage =
  | "parse_request"
  | "claim_authorization_link"
  | "load_connection"
  | "configure_provider"
  | "decrypt_access_token"
  | "reserve_rest_budget"
  | "list_vehicle_mappings"
  | "validate_primary_mapping"
  | "claim_container_operation"
  | "inspect_or_create_container"
  | "persist_vehicle_link"
  | "release_authorization_link";

export type BmwLinkFailure = Readonly<{
  status: number;
  code: string;
  message: string;
  category:
    | "invalid_request"
    | "claim_failure"
    | "database_failure"
    | "provider_response"
    | "authorization_failure"
    | "quota_exhaustion"
    | "container_required"
    | "container_creation_uncertain"
    | "provider_unavailable"
    | "configuration_failure";
  providerCode?: string;
  retryAfterSeconds?: number;
  containerDiagnostics?: BmwContainerCompatibilityDiagnostics;
}>;

const databaseStages = new Set<BmwLinkStage>([
  "claim_authorization_link",
  "load_connection",
  "reserve_rest_budget",
  "claim_container_operation",
  "persist_vehicle_link",
  "release_authorization_link"
]);

function boundedRetryAfter(value: number | undefined): number | undefined {
  return value === undefined || !Number.isFinite(value)
    ? undefined
    : Math.max(1, Math.min(86_400, Math.ceil(value)));
}

export function authorizationLinkClaimUnavailable(): BmwLinkFailure {
  return {
    status: 409,
    code: "bmw_link_claim_unavailable",
    message:
      "This authorization link is expired, already being processed, or no longer current. Check authorization again before retrying.",
    category: "claim_failure"
  };
}

export function classifyBmwLinkError(
  error: unknown,
  stage: BmwLinkStage,
  options: { allowCreateContainer?: boolean } = {}
): BmwLinkFailure {
  if (error instanceof ZodError) {
    return {
      status: 400,
      code: "invalid_request",
      message: "Check the submitted BMW link fields.",
      category: "invalid_request"
    };
  }

  if (error instanceof BmwProviderError) {
    const providerCode = error.code;
    const retryAfterSeconds = boundedRetryAfter(error.retryAfterSeconds);
    if (providerCode === "container_required") {
      return {
        status: 409,
        code: "bmw_container_required",
        message: options.allowCreateContainer
          ? "BMW could not provide a compatible container. Review the container limit before retrying."
          : "No compatible active BMW container is available. Select the explicit container-creation option only if you approve creating one, then retry.",
        category: "container_required",
        providerCode,
        ...(error.containerDiagnostics ? { containerDiagnostics: error.containerDiagnostics } : {})
      };
    }
    if (providerCode === "container_creation_uncertain") {
      return {
        status: 409,
        code: "bmw_container_creation_uncertain",
        message:
          "BMW may have created the container, but MBoard did not receive a reliable result. Retry linking without approving another creation so MBoard can reconcile first.",
        category: "container_creation_uncertain",
        providerCode,
        ...(error.containerDiagnostics ? { containerDiagnostics: error.containerDiagnostics } : {})
      };
    }
    if (providerCode === "invalid_response") {
      return {
        status: 502,
        code: "bmw_invalid_response",
        message: "BMW returned an unexpected response while MBoard was linking the vehicle.",
        category: "provider_response",
        providerCode
      };
    }
    if (
      providerCode === "unauthorized" ||
      providerCode === "forbidden" ||
      providerCode === "invalid_grant" ||
      providerCode === "access_denied" ||
      providerCode === "expired_token"
    ) {
      return {
        status: 409,
        code: "bmw_authorization_failed",
        message:
          "BMW authorization is no longer valid for this link operation. Start authorization again.",
        category: "authorization_failure",
        providerCode
      };
    }
    if (providerCode === "local_quota_exhausted" || providerCode === "rate_limited") {
      return {
        status: 429,
        code: "bmw_quota_exhausted",
        message: retryAfterSeconds
          ? `BMW requests are temporarily limited. Retry after about ${retryAfterSeconds} seconds.`
          : "BMW requests are temporarily limited. Retry later.",
        category: "quota_exhaustion",
        providerCode,
        ...(retryAfterSeconds ? { retryAfterSeconds } : {})
      };
    }
    if (providerCode === "authorization_pending" || providerCode === "slow_down") {
      return {
        status: 409,
        code: "bmw_authorization_not_ready",
        message: "BMW authorization is not ready yet. Wait before checking authorization again.",
        category: "authorization_failure",
        providerCode,
        ...(retryAfterSeconds ? { retryAfterSeconds } : {})
      };
    }
    if (providerCode === "request_rejected") {
      return {
        status: 502,
        code: "bmw_request_rejected",
        message: "BMW rejected the vehicle-link request.",
        category: "provider_response",
        providerCode
      };
    }
    return {
      status: 503,
      code: "bmw_provider_unavailable",
      message: "BMW is temporarily unavailable. Retry the link operation later.",
      category: "provider_unavailable",
      providerCode
    };
  }

  if (
    error instanceof Error &&
    (error.message === "container_scope_unavailable" ||
      error.message === "container_operation_busy")
  ) {
    return {
      status: 409,
      code: "bmw_container_claim_failed",
      message:
        "The BMW container operation is no longer current or is already in progress. Retry once.",
      category: "claim_failure"
    };
  }

  if (databaseStages.has(stage)) {
    return {
      status: 500,
      code: "bmw_link_database_failed",
      message: "MBoard could not complete the database step for the BMW vehicle link.",
      category: "database_failure"
    };
  }

  if (stage === "configure_provider" || stage === "decrypt_access_token") {
    return {
      status: 500,
      code: "bmw_link_configuration_failed",
      message: "The local BMW connection configuration could not be used.",
      category: "configuration_failure"
    };
  }

  return {
    status: 503,
    code: "bmw_provider_unavailable",
    message: "BMW could not complete the vehicle-link operation. Retry later.",
    category: "provider_unavailable"
  };
}

export function writeBmwLinkDiagnostic(stage: BmwLinkStage, failure: BmwLinkFailure): void {
  const diagnostic = {
    level: "error",
    event: "bmw_vehicle_link_failed",
    stage,
    category: failure.category,
    apiCode: failure.code,
    ...(failure.providerCode ? { providerCode: failure.providerCode } : {}),
    ...(failure.retryAfterSeconds ? { retryAfterSeconds: failure.retryAfterSeconds } : {}),
    ...(failure.containerDiagnostics
      ? { containerCompatibility: failure.containerDiagnostics }
      : {})
  };
  process.stderr.write(`${JSON.stringify(diagnostic)}\n`);
}
