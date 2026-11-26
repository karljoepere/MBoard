export type DataProvenance = "fictional-demo" | "manual" | "provider";

export interface TimedMeasurement<T> {
  readonly measuredAt: string;
  readonly provenance: DataProvenance;
  readonly value: T;
}

export interface DemoVehicleIdentity {
  readonly chassis: string;
  readonly engine: string | null;
  readonly id: string;
  readonly model: string;
  readonly year: number;
}

export interface OverviewEvent {
  readonly id: string;
  readonly occurredOn: string;
  readonly title: string;
  readonly type: "maintenance" | "expense" | "tire" | "track" | "other";
}

export interface OverviewActionItem {
  readonly id: string;
  readonly status: "open" | "closed";
  readonly title: string;
  readonly type: "issue" | "task";
}

export interface OverviewSnapshot {
  readonly actionItems: readonly OverviewActionItem[];
  readonly events: readonly OverviewEvent[];
  readonly fuelLiters: TimedMeasurement<number> | null;
  readonly odometerKm: TimedMeasurement<number> | null;
  readonly rangeKm: TimedMeasurement<number> | null;
  readonly vehicle: DemoVehicleIdentity;
}

export interface OverviewProvider {
  getOverview(vehicleId: string): Promise<OverviewSnapshot | null>;
}

export * from "./vehicle-service";
export * from "./bmw-service";
