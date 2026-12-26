/**
 * Milestone 8 — Expenses page service (ADR-020). Read-only: it resolves the owner's vehicle on
 * every call and derives the statistics from the vehicle's canonical expense rows, refuel-owned
 * expenses included, through an owner-scoped repository.
 */
import {
  buildExpenseStatistics,
  type ExpenseStatistics,
  type StatisticsExpense
} from "./expense-statistics";
import { localCalendarDate } from "./maintenance";
import type {
  ApplicationPrincipal,
  GarageRepositoryPort,
  OdometerRepositoryPort,
  VehicleRecord
} from "./vehicle-service";

/**
 * Owner-scoped read of every expense of one vehicle (refuel-owned ones too), with the owning
 * refuel and the linked event's ownership scope. Sets the RLS owner context and filters by owner
 * and vehicle explicitly; a foreign vehicle yields no rows.
 */
export interface ExpenseStatisticsRepositoryPort {
  listStatisticsExpenses(ownerId: string, vehicleId: string): Promise<StatisticsExpense[]>;
}

export type ExpensesPageView = ExpenseStatistics & {
  vehicle: Pick<VehicleRecord, "id" | "model" | "acquiredOn" | "acquisitionPriceEurCents">;
  /** Today's Europe/Tallinn date the statistics were computed for. */
  today: string;
};

export class ExpenseStatisticsService {
  constructor(
    private readonly garage: GarageRepositoryPort,
    private readonly repository: ExpenseStatisticsRepositoryPort,
    /** M12c: the latest accepted reading for Cost per km (All time only). */
    private readonly odometer: Pick<OdometerRepositoryPort, "latestApplicable">,
    private readonly clock: () => Date = () => new Date()
  ) {}

  /** The statistics for All time (`year === null`) or one year; `null` for a foreign vehicle. */
  async view(
    principal: ApplicationPrincipal,
    vehicleId: string,
    year: number | null
  ): Promise<ExpensesPageView | null> {
    const vehicle = await this.garage.find(principal.userId, vehicleId);
    if (!vehicle || vehicle.ownerId !== principal.userId) return null;
    const [rows, latest] = await Promise.all([
      this.repository.listStatisticsExpenses(principal.userId, vehicle.id),
      year === null
        ? this.odometer.latestApplicable(principal.userId, vehicle.id)
        : Promise.resolve(null)
    ]);
    const today = localCalendarDate(this.clock());
    return {
      ...buildExpenseStatistics({
        rows,
        year,
        today,
        acquiredOn: vehicle.acquiredOn,
        acquisitionPriceCents: vehicle.acquisitionPriceEurCents,
        acquisitionKm: vehicle.acquisitionKm,
        latestReading: latest ? { km: latest.km, precision: latest.precision } : null
      }),
      vehicle: {
        id: vehicle.id,
        model: vehicle.model,
        acquiredOn: vehicle.acquiredOn,
        acquisitionPriceEurCents: vehicle.acquisitionPriceEurCents
      },
      today
    };
  }
}
