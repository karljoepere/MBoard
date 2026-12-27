import { createHash, randomBytes } from "node:crypto";

import { z } from "zod";

import {
  BMW_DESCRIPTORS,
  liveDescriptorAllowlist,
  supportedDescriptorAllowlist,
  type ProviderMeasurement
} from "./descriptor-registry";

export const BMW_PERSONAL_ENDPOINTS = {
  authorizationOrigin: "https://customer.bmwgroup.com",
  deviceCode: "https://customer.bmwgroup.com/gcdm/oauth/device/code",
  token: "https://customer.bmwgroup.com/gcdm/oauth/token",
  apiOrigin: "https://api-cardata.bmwgroup.com",
  mappings: "https://api-cardata.bmwgroup.com/customers/vehicles/mappings",
  containers: "https://api-cardata.bmwgroup.com/customers/containers"
} as const;

export const BMW_PERSONAL_POLICY = {
  scopes: "authenticate_user openid cardata:streaming:read cardata:api:read",
  apiVersion: "v1",
  dailyRequestLimit: 50,
  dailyResetUtc: "00:00",
  maximumContainers: 10,
  documentedRefreshTokenSeconds: 1_209_600,
  requestTimeoutMs: 10_000,
  maximumRetryAfterSeconds: 86_400,
  maximumResponseBytes: 262_144
} as const;

export type BmwCapabilities = {
  restSnapshot: boolean;
  streaming: boolean;
  tokenRefresh: boolean;
  revocation: "unavailable";
  descriptors: readonly string[];
};

export type BmwDeviceAuthorization = {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  pollIntervalSeconds: number;
  expiresAt: Date;
  codeVerifier: string;
};

export type BmwTokens = {
  accessToken: string;
  idToken: string;
  refreshToken: string;
  accessTokenExpiresAt: Date;
  idTokenExpiresAt: Date;
  refreshTokenExpiresAt: Date;
  refreshTokenReplaced: boolean;
  gcid: string;
  scope: string;
};

export type BmwAuthorizationPending = {
  pending: true;
  slowDownSeconds: number;
  /** BMW didn't answer properly; that is still pending, not a refusal. */
  unanswered?: true;
};

export type BmwVehicleMapping = { vin: string; mappingType: "PRIMARY" | "SECONDARY" };
export type BmwContainer = {
  id: string;
  name: string | null;
  state: "ACTIVE" | "DELETED";
  descriptors: readonly string[];
};

export type BmwContainerCompatibilityDiagnostics = Readonly<{
  containerCount: number;
  activeContainerCount: number;
  deletedContainerCount: number;
  minimumMissingDescriptorCount: number;
  missingAllowlistedDescriptors: readonly string[];
}>;

export type BmwSnapshot = {
  vin: string;
  providerEnvelopeAt: string | null;
  receivedAt: Date;
  measurements: readonly ProviderMeasurement[];
};

export interface BmwProvider {
  readonly mode: "mock" | "personal";
  capabilities(): BmwCapabilities;
  initiateDeviceAuthorization?(now?: Date): Promise<BmwDeviceAuthorization>;
  pollDeviceAuthorization?(
    authorization: Pick<BmwDeviceAuthorization, "deviceCode" | "codeVerifier" | "expiresAt">,
    now?: Date
  ): Promise<BmwTokens | BmwAuthorizationPending>;
  refreshTokens?(
    refreshToken: string,
    now?: Date,
    previousRefreshExpiresAt?: Date
  ): Promise<BmwTokens>;
  listVehicleMappings(accessToken: string): Promise<readonly BmwVehicleMapping[]>;
  getOrCreateContainer(
    accessToken: string,
    input: {
      name: string;
      descriptors: readonly string[];
      allowCreate: boolean;
      beforeCreateDispatch?: () => Promise<void>;
      onInspectionComplete?: () => void;
    }
  ): Promise<BmwContainer>;
  getSnapshot(accessToken: string, vin: string, containerId: string): Promise<BmwSnapshot>;
  disconnect(): Promise<void>;
}

export class BmwProviderError extends Error {
  constructor(
    readonly code:
      | "authorization_pending"
      | "slow_down"
      | "access_denied"
      | "expired_token"
      | "invalid_grant"
      | "rate_limited"
      | "local_quota_exhausted"
      | "account_mismatch"
      | "unauthorized"
      | "forbidden"
      | "request_rejected"
      | "provider_unavailable"
      | "invalid_response"
      | "container_required"
      | "container_creation_uncertain",
    message: string,
    readonly retryAfterSeconds?: number,
    readonly containerDiagnostics?: BmwContainerCompatibilityDiagnostics
  ) {
    super(message);
  }
}

type HttpTransport = (url: string, init: RequestInit) => Promise<Response>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asPlainRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const supportedDescriptors = new Set<string>(supportedDescriptorAllowlist());

const deviceCodeResponseSchema = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.string().url(),
  interval: z.number().int().positive(),
  expires_in: z.number().int().positive()
});

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  id_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive(),
  refresh_expires_in: z.number().int().positive().optional(),
  gcid: z.string().min(1),
  scope: z.string().min(1)
});

const containerSummarySchema = z
  .object({
    containerId: z.string().trim().min(1).max(256),
    name: z.string().max(256).optional(),
    purpose: z.string().max(1_024).optional(),
    state: z.enum(["ACTIVE", "DELETED"]),
    created: z.iso.datetime({ offset: true }).optional()
  })
  .strict();

const containerListSchema = z
  .object({ containers: z.array(containerSummarySchema).max(100) })
  .strict();

const containerDetailsSchema = containerSummarySchema
  .extend({ technicalDescriptors: z.array(z.string().trim().min(1).max(256)).max(1_000) })
  .strict();

function assertPersonalUrl(value: string, expectedOrigin: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.origin !== expectedOrigin) {
    throw new BmwProviderError("invalid_response", "BMW returned an unapproved URL.");
  }
  return url;
}

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(64));
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { verifier, challenge };
}

function jwtExpiry(token: string): Date | null {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")
    ) as {
      exp?: unknown;
    };
    return typeof payload.exp === "number" ? new Date(payload.exp * 1_000) : null;
  } catch {
    return null;
  }
}

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.body)
    throw new BmwProviderError("invalid_response", "BMW returned an empty response.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read().catch(() => {
      throw new BmwProviderError("provider_unavailable", "BMW's answer was interrupted.");
    });
    if (done) break;
    size += value.byteLength;
    if (size > BMW_PERSONAL_POLICY.maximumResponseBytes) {
      await reader.cancel();
      throw new BmwProviderError("invalid_response", "BMW response exceeded the size limit.");
    }
    chunks.push(value);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BmwProviderError("invalid_response", "BMW returned malformed JSON.");
  }
}

/** The pause BMW asks for, in seconds; never more than a day, whatever the header says. */
export function retryAfterSeconds(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0)
    return Math.min(seconds, BMW_PERSONAL_POLICY.maximumRetryAfterSeconds);
  const at = new Date(value).getTime();
  return Number.isFinite(at)
    ? Math.min(
        Math.max(0, Math.ceil((at - now) / 1_000)),
        BMW_PERSONAL_POLICY.maximumRetryAfterSeconds
      )
    : undefined;
}

/** The OAuth error word of a refused token request, if the body holds one. */
async function oauthError(response: Response): Promise<string | null> {
  try {
    const error = asPlainRecord(await boundedJson(response))?.error;
    return typeof error === "string" ? error : null;
  } catch {
    return null;
  }
}

function tokensFromResponse(
  value: unknown,
  now: Date,
  previousRefreshToken?: string,
  previousRefreshExpiresAt?: Date
): BmwTokens {
  const parsed = tokenResponseSchema.safeParse(value);
  if (!parsed.success)
    throw new BmwProviderError("invalid_response", "BMW returned an incomplete token response.");
  const refreshToken = parsed.data.refresh_token ?? previousRefreshToken;
  if (!refreshToken)
    throw new BmwProviderError("invalid_response", "BMW omitted the initial refresh token.");
  const refreshTokenReplaced = parsed.data.refresh_token !== undefined;
  const accessTokenExpiresAt = new Date(now.getTime() + parsed.data.expires_in * 1_000);
  return {
    accessToken: parsed.data.access_token,
    idToken: parsed.data.id_token,
    refreshToken,
    accessTokenExpiresAt,
    idTokenExpiresAt: jwtExpiry(parsed.data.id_token) ?? accessTokenExpiresAt,
    refreshTokenExpiresAt:
      !refreshTokenReplaced && previousRefreshExpiresAt
        ? previousRefreshExpiresAt
        : new Date(
            now.getTime() +
              (parsed.data.refresh_expires_in ??
                BMW_PERSONAL_POLICY.documentedRefreshTokenSeconds) *
                1_000
          ),
    refreshTokenReplaced,
    gcid: parsed.data.gcid,
    scope: parsed.data.scope
  };
}

export class PersonalBmwCarDataProvider implements BmwProvider {
  readonly mode = "personal" as const;

  constructor(
    private readonly clientId: string,
    private readonly transport: HttpTransport = fetch,
    private readonly beforeRestRequest?: () => Promise<void>
  ) {
    if (!clientId) throw new Error("BMW personal client ID is required.");
  }

  capabilities(): BmwCapabilities {
    return {
      restSnapshot: true,
      streaming: true,
      tokenRefresh: true,
      revocation: "unavailable",
      descriptors: liveDescriptorAllowlist()
    };
  }

  async initiateDeviceAuthorization(now = new Date()): Promise<BmwDeviceAuthorization> {
    const pkce = createPkce();
    const body = new URLSearchParams({
      client_id: this.clientId,
      response_type: "device_code",
      scope: BMW_PERSONAL_POLICY.scopes,
      code_challenge: pkce.challenge,
      code_challenge_method: "S256"
    });
    const response = await this.send(BMW_PERSONAL_ENDPOINTS.deviceCode, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(BMW_PERSONAL_POLICY.requestTimeoutMs),
      redirect: "error"
    });
    if (!response.ok) throw this.httpError(response);
    const parsed = deviceCodeResponseSchema.safeParse(await boundedJson(response));
    if (!parsed.success)
      throw new BmwProviderError(
        "invalid_response",
        "BMW returned an invalid device-code response."
      );
    const verificationUri = assertPersonalUrl(
      parsed.data.verification_uri,
      BMW_PERSONAL_ENDPOINTS.authorizationOrigin
    ).toString();
    return {
      deviceCode: parsed.data.device_code,
      userCode: parsed.data.user_code,
      verificationUri,
      pollIntervalSeconds: parsed.data.interval,
      expiresAt: new Date(now.getTime() + parsed.data.expires_in * 1_000),
      codeVerifier: pkce.verifier
    };
  }

  async pollDeviceAuthorization(
    authorization: Pick<BmwDeviceAuthorization, "deviceCode" | "codeVerifier" | "expiresAt">,
    now = new Date()
  ): Promise<BmwTokens | BmwAuthorizationPending> {
    try {
      return await this.requestDeviceTokens(authorization, now);
    } catch (error) {
      // BMW's own trouble says nothing about the owner's approval: keep asking (M12f).
      if (error instanceof BmwProviderError && error.code === "provider_unavailable")
        return { pending: true, slowDownSeconds: 0, unanswered: true };
      throw error;
    }
  }

  private async requestDeviceTokens(
    authorization: Pick<BmwDeviceAuthorization, "deviceCode" | "codeVerifier" | "expiresAt">,
    now: Date
  ): Promise<BmwTokens | BmwAuthorizationPending> {
    if (authorization.expiresAt <= now)
      throw new BmwProviderError("expired_token", "BMW authorization expired.");
    const response = await this.send(BMW_PERSONAL_ENDPOINTS.token, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.clientId,
        device_code: authorization.deviceCode,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        code_verifier: authorization.codeVerifier
      }),
      signal: AbortSignal.timeout(BMW_PERSONAL_POLICY.requestTimeoutMs),
      redirect: "error"
    });
    if (response.ok) return tokensFromResponse(await boundedJson(response), now);
    if (response.status >= 500) throw this.httpError(response);
    if (response.status === 429) return { pending: true, slowDownSeconds: 5, unanswered: true };
    const error = await oauthError(response);
    if (error === "authorization_pending") return { pending: true, slowDownSeconds: 0 };
    if (error === "slow_down") return { pending: true, slowDownSeconds: 5 };
    if (error === "access_denied")
      throw new BmwProviderError("access_denied", "BMW authorization was denied.");
    if (error === "expired_token")
      throw new BmwProviderError("expired_token", "BMW authorization expired.");
    throw this.httpError(response);
  }

  /**
   * Exchanges the refresh token. `invalid_grant` means BMW refused it (that error word, or a 400 or
   * 401 answer); every other failure says nothing about the token, so the caller keeps it and tries
   * again later.
   */
  async refreshTokens(
    refreshToken: string,
    now = new Date(),
    previousRefreshExpiresAt?: Date
  ): Promise<BmwTokens> {
    const response = await this.send(BMW_PERSONAL_ENDPOINTS.token, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: this.clientId
      }),
      signal: AbortSignal.timeout(BMW_PERSONAL_POLICY.requestTimeoutMs),
      redirect: "error"
    });
    if (response.ok)
      return tokensFromResponse(
        await boundedJson(response),
        now,
        refreshToken,
        previousRefreshExpiresAt
      );
    if (
      response.status === 400 ||
      response.status === 401 ||
      (response.status !== 429 &&
        response.status < 500 &&
        (await oauthError(response)) === "invalid_grant")
    )
      throw new BmwProviderError("invalid_grant", "BMW requires reauthorization.");
    throw this.httpError(response);
  }

  async listVehicleMappings(accessToken: string): Promise<readonly BmwVehicleMapping[]> {
    const { value } = await this.apiJson(BMW_PERSONAL_ENDPOINTS.mappings, accessToken);
    const record = asRecord(value);
    const list: unknown[] = Array.isArray(value)
      ? value
      : record && Array.isArray(record.mappings)
        ? record.mappings
        : (() => {
            throw new BmwProviderError(
              "invalid_response",
              "BMW returned invalid vehicle mappings."
            );
          })();
    return list.flatMap((item): BmwVehicleMapping[] => {
      const itemRecord = asRecord(item);
      if (!itemRecord) return [];
      const vin = typeof itemRecord.vin === "string" ? itemRecord.vin.toUpperCase() : "";
      const rawType = itemRecord.mappingType ?? itemRecord.mapping_type ?? itemRecord.type;
      const mappingType =
        rawType === "PRIMARY" ? "PRIMARY" : rawType === "SECONDARY" ? "SECONDARY" : null;
      return /^[A-HJ-NPR-Z0-9]{17}$/.test(vin) && mappingType === "PRIMARY"
        ? [{ vin, mappingType }]
        : [];
    });
  }

  async getOrCreateContainer(
    accessToken: string,
    input: {
      name: string;
      descriptors: readonly string[];
      allowCreate: boolean;
      beforeCreateDispatch?: () => Promise<void>;
      onInspectionComplete?: () => void;
    }
  ): Promise<BmwContainer> {
    const { value } = await this.apiJson(BMW_PERSONAL_ENDPOINTS.containers, accessToken);
    const parsedList = containerListSchema.safeParse(value);
    if (!parsedList.success)
      throw new BmwProviderError("invalid_response", "BMW returned an invalid container list.");
    const summaries = parsedList.data.containers;
    if (new Set(summaries.map(({ containerId }) => containerId)).size !== summaries.length)
      throw new BmwProviderError(
        "invalid_response",
        "BMW returned duplicate container identities."
      );
    const requested = [...new Set(input.descriptors)].sort();
    const activeSummaries = summaries.filter(({ state }) => state === "ACTIVE");
    const activeContainers: BmwContainer[] = [];
    for (const summary of activeSummaries) {
      const detailsUrl = new URL(
        `/customers/containers/${encodeURIComponent(summary.containerId)}`,
        BMW_PERSONAL_ENDPOINTS.apiOrigin
      );
      const { value: detailsValue } = await this.apiJson(detailsUrl.toString(), accessToken);
      const parsedDetails = containerDetailsSchema.safeParse(detailsValue);
      if (!parsedDetails.success)
        throw new BmwProviderError("invalid_response", "BMW returned malformed container details.");
      const details = parsedDetails.data;
      if (details.containerId !== summary.containerId)
        throw new BmwProviderError(
          "invalid_response",
          "BMW container details did not match the requested identity."
        );
      if (details.state !== "ACTIVE")
        throw new BmwProviderError(
          "invalid_response",
          "BMW container state changed during compatibility inspection."
        );
      activeContainers.push({
        id: details.containerId,
        name: details.name ?? summary.name ?? null,
        state: details.state,
        descriptors: [...new Set(details.technicalDescriptors)]
      });
    }
    const closestActive = activeContainers
      .map((container) => ({
        container,
        missing: requested.filter((descriptor) => !container.descriptors.includes(descriptor))
      }))
      .sort((left, right) => left.missing.length - right.missing.length)[0];
    const containerDiagnostics: BmwContainerCompatibilityDiagnostics = {
      containerCount: summaries.length,
      activeContainerCount: activeContainers.length,
      deletedContainerCount: summaries.filter(({ state }) => state === "DELETED").length,
      minimumMissingDescriptorCount: closestActive?.missing.length ?? requested.length,
      missingAllowlistedDescriptors: closestActive?.missing ?? requested
    };
    const compatible = activeContainers.find(
      (container) =>
        container.state === "ACTIVE" &&
        requested.every((descriptor) => container.descriptors.includes(descriptor))
    );
    if (compatible) return compatible;
    input.onInspectionComplete?.();
    if (!input.allowCreate)
      throw new BmwProviderError(
        "container_required",
        "No compatible BMW container is available.",
        undefined,
        containerDiagnostics
      );
    if (summaries.length >= BMW_PERSONAL_POLICY.maximumContainers)
      throw new BmwProviderError(
        "container_required",
        "The BMW container limit has been reached.",
        undefined,
        containerDiagnostics
      );
    let created: unknown;
    let creationDispatched = false;
    try {
      ({ value: created } = await this.apiJson(
        BMW_PERSONAL_ENDPOINTS.containers,
        accessToken,
        {
          method: "POST",
          body: JSON.stringify({
            name: input.name,
            purpose: "MBoard owner telemetry",
            technicalDescriptors: requested
          })
        },
        async () => {
          await input.beforeCreateDispatch?.();
          creationDispatched = true;
        }
      ));
    } catch (error) {
      if (!creationDispatched) throw error;
      if (
        error instanceof BmwProviderError &&
        error.code !== "invalid_response" &&
        error.code !== "provider_unavailable"
      )
        throw error;
      throw new BmwProviderError(
        "container_creation_uncertain",
        "BMW container creation outcome requires reconciliation."
      );
    }
    const parsedCreated = containerDetailsSchema.safeParse(created);
    if (
      !parsedCreated.success ||
      parsedCreated.data.state !== "ACTIVE" ||
      !requested.every((descriptor) => parsedCreated.data.technicalDescriptors.includes(descriptor))
    )
      throw new BmwProviderError(
        "container_creation_uncertain",
        "BMW container creation outcome requires reconciliation."
      );
    return {
      id: parsedCreated.data.containerId,
      name: parsedCreated.data.name ?? input.name,
      state: parsedCreated.data.state,
      descriptors: [...new Set(parsedCreated.data.technicalDescriptors)]
    };
  }

  async getSnapshot(accessToken: string, vin: string, containerId: string): Promise<BmwSnapshot> {
    const normalizedVin = vin.toUpperCase();
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(normalizedVin))
      throw new Error("A valid mapped VIN is required.");
    const url = new URL(
      `/customers/vehicles/${encodeURIComponent(normalizedVin)}/telematicData`,
      BMW_PERSONAL_ENDPOINTS.apiOrigin
    );
    url.searchParams.set("containerId", containerId);
    const { value, receivedAt } = await this.apiJson(url.toString(), accessToken);
    const record = asPlainRecord(value);
    const providerEnvelopeAt =
      record && typeof record.messageTimestamp === "string" ? record.messageTimestamp : null;
    const rawData = record ? asPlainRecord(record.telematicData) : null;
    if (!rawData || Object.keys(rawData).length === 0)
      throw new BmwProviderError("invalid_response", "BMW returned an invalid snapshot.");
    const measurements = Object.entries(rawData).flatMap(
      ([descriptor, item]): ProviderMeasurement[] => {
        if (!supportedDescriptors.has(descriptor)) return [];
        const itemRecord = asPlainRecord(item);
        const allowedKeys = new Set(["value", "unit", "timestamp"]);
        if (
          !itemRecord ||
          Object.keys(itemRecord).some((key) => !allowedKeys.has(key)) ||
          !Object.hasOwn(itemRecord, "value") ||
          (typeof itemRecord.timestamp !== "string" && itemRecord.timestamp !== null) ||
          (typeof itemRecord.unit !== "string" &&
            itemRecord.unit !== null &&
            itemRecord.unit !== undefined)
        )
          throw new BmwProviderError(
            "invalid_response",
            "BMW returned a malformed measurement entry."
          );
        return [
          {
            descriptor,
            value: itemRecord.value,
            unit: itemRecord.unit as string | null | undefined,
            measuredAt: itemRecord.timestamp,
            providerEnvelopeAt
          }
        ];
      }
    );
    if (measurements.length === 0)
      throw new BmwProviderError(
        "invalid_response",
        "BMW returned an unrecognized snapshot payload."
      );
    return { vin: normalizedVin, providerEnvelopeAt, receivedAt, measurements };
  }

  async disconnect(): Promise<void> {
    // BMW's current personal documentation exposes no verified revocation endpoint.
  }

  private async apiJson(
    url: string,
    accessToken: string,
    init: RequestInit = {},
    beforeDispatch?: () => Promise<void>
  ): Promise<{ value: unknown; receivedAt: Date }> {
    assertPersonalUrl(url, BMW_PERSONAL_ENDPOINTS.apiOrigin);
    await this.beforeRestRequest?.();
    await beforeDispatch?.();
    const response = await this.send(url, {
      ...init,
      method: init.method ?? "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        "x-version": BMW_PERSONAL_POLICY.apiVersion,
        ...init.headers
      },
      signal: AbortSignal.timeout(BMW_PERSONAL_POLICY.requestTimeoutMs),
      redirect: "error"
    });
    const receivedAt = new Date();
    if (!response.ok) throw this.httpError(response);
    return { value: await boundedJson(response), receivedAt };
  }

  /** Every request; a lost connection, DNS failure or timeout becomes `provider_unavailable`. */
  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.transport(url, init);
    } catch (error) {
      if (error instanceof BmwProviderError) throw error;
      throw new BmwProviderError("provider_unavailable", "BMW could not be reached.");
    }
  }

  private httpError(response: Response): BmwProviderError {
    const pause = retryAfterSeconds(response.headers.get("retry-after"));
    if (response.status === 401)
      return new BmwProviderError("unauthorized", "BMW authentication failed.");
    if (response.status === 403)
      return new BmwProviderError("forbidden", "BMW denied access to the requested resource.");
    if (response.status === 429)
      return new BmwProviderError("rate_limited", "BMW rate limit reached.", pause);
    if (response.status >= 400 && response.status < 500)
      return new BmwProviderError("request_rejected", "BMW rejected the requested operation.");
    return new BmwProviderError(
      "provider_unavailable",
      "BMW service is temporarily unavailable.",
      pause
    );
  }
}

export class DeterministicMockBmwProvider implements BmwProvider {
  readonly mode = "mock" as const;
  private readonly vin = "WBADUMMY000000001";

  capabilities(): BmwCapabilities {
    return {
      restSnapshot: true,
      streaming: false,
      tokenRefresh: false,
      revocation: "unavailable",
      descriptors: [
        BMW_DESCRIPTORS.ODOMETER,
        BMW_DESCRIPTORS.FUEL_LITERS,
        BMW_DESCRIPTORS.REMAINING_RANGE,
        BMW_DESCRIPTORS.BATTERY_VOLTAGE
      ]
    };
  }

  async listVehicleMappings(): Promise<readonly BmwVehicleMapping[]> {
    return [{ vin: this.vin, mappingType: "PRIMARY" }];
  }

  async getOrCreateContainer(): Promise<BmwContainer> {
    return {
      id: "mock-container-v1",
      name: "MBoard deterministic mock",
      state: "ACTIVE",
      descriptors: this.capabilities().descriptors
    };
  }

  async getSnapshot(_token: string, vin: string): Promise<BmwSnapshot> {
    if (vin !== this.vin) throw new BmwProviderError("forbidden", "Mock VIN is not mapped.");
    const measuredAt = "2026-01-10T10:00:00.000Z";
    return {
      vin,
      providerEnvelopeAt: measuredAt,
      receivedAt: new Date(measuredAt),
      measurements: [
        { descriptor: BMW_DESCRIPTORS.ODOMETER, value: 64_000, unit: "km", measuredAt },
        { descriptor: BMW_DESCRIPTORS.FUEL_LITERS, value: 31, unit: "l", measuredAt },
        { descriptor: BMW_DESCRIPTORS.REMAINING_RANGE, value: 250, unit: "km", measuredAt },
        { descriptor: BMW_DESCRIPTORS.BATTERY_VOLTAGE, value: 12.4, unit: "V", measuredAt }
      ]
    };
  }

  async disconnect(): Promise<void> {}
}
