import type { ApplicationPrincipal } from "./vehicle-service";

export type SafeBmwConnection = {
  id: string;
  providerMode: "mock" | "personal";
  status:
    | "disabled"
    | "authorization_pending"
    | "mapping_required"
    | "ready"
    | "reauthorization_required"
    | "disconnected"
    | "error";
  streamStatus:
    | "stopped"
    | "connecting"
    | "connected"
    | "subscribed"
    | "backoff"
    | "authorization_failed"
    | "error";
  lastSuccessfulSyncAt: Date | null;
  lastMeasurementAt: Date | null;
  lastErrorCode: string | null;
  /** The connection's car; `linked: false` once it was disconnected or the link ended. */
  vehicle: { id: string; model: string; linked: boolean } | null;
  /** Signed in at BMW, but no car chosen yet: the vehicle list can be loaded again (M12f). */
  openSignIn: { attemptId: string; vehicleId: string } | null;
};

/** An accepted "Sync now"; `delayedUntil` when BMW's daily request limit is used up. */
export type BmwSyncRequest = { delayedUntil: Date | null };

/** One BMW connection works with one car (ADR-030): another car holds it. */
export class BmwConnectionInUseError extends Error {
  constructor(readonly vehicleModel: string) {
    super(
      `This BMW connection is already used by ${vehicleModel}. One BMW connection works with one car: disconnect it first to use it for another car.`
    );
    this.name = "BmwConnectionInUseError";
  }
}

export type SafeAuthorizationAttempt = {
  id: string;
  status:
    "pending" | "authorized" | "linking" | "linked" | "denied" | "expired" | "cancelled" | "failed";
  userCode: string;
  verificationUri: string;
  pollIntervalSeconds: number;
  expiresAt: Date;
};

export type NormalizedTelemetryInput = {
  descriptor: string;
  measuredAt: Date | null;
  observedAt: Date;
  providerEnvelopeAt: Date | null;
  normalizedValue: number | null;
  normalizedStatusCode: string | null;
  structuredValue: unknown | null;
  canonicalUnit: "km" | "litres" | "percent" | "volts" | null;
  originalValue: string | null;
  originalUnit: string | null;
  availability: "available" | "unavailable" | "quarantined";
  reason: string | null;
  dedupKey: string;
};

export type LatestTelemetryRecord = {
  descriptor: string;
  measuredAt: Date;
  receivedAt: Date;
  normalizedValue: string | null;
  normalizedStatusCode: string | null;
  structuredValue: unknown | null;
  canonicalUnit: string | null;
  source: "mock" | "bmw_rest" | "bmw_mqtt";
};

export interface BmwConnectionRepositoryPort {
  listSafe(ownerId: string): Promise<SafeBmwConnection[]>;
  createMock(ownerId: string, vehicleId: string): Promise<SafeBmwConnection | null>;
  disconnect(ownerId: string, connectionId: string): Promise<boolean>;
  requestSync(
    ownerId: string,
    connectionId: string,
    vehicleId: string
  ): Promise<BmwSyncRequest | null>;
}

export class BmwService {
  constructor(private readonly connections: BmwConnectionRepositoryPort) {}

  list(principal: ApplicationPrincipal): Promise<SafeBmwConnection[]> {
    return this.connections.listSafe(principal.userId);
  }

  connectMock(principal: ApplicationPrincipal, vehicleId: string) {
    return this.connections.createMock(principal.userId, vehicleId);
  }

  disconnect(principal: ApplicationPrincipal, connectionId: string) {
    return this.connections.disconnect(principal.userId, connectionId);
  }

  requestSync(principal: ApplicationPrincipal, connectionId: string, vehicleId: string) {
    return this.connections.requestSync(principal.userId, connectionId, vehicleId);
  }
}
