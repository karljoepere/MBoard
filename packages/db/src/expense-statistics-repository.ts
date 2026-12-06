import { and, asc, eq, sql } from "drizzle-orm";
import type { ExpenseStatisticsRepositoryPort, StatisticsExpense } from "@mboard/domain";

import type { MBoardDatabase } from "./client";
import { expenses, refuels, serviceEvents } from "./schema";

/**
 * Milestone 8 (ADR-020): the read behind the Expenses page. Unlike
 * `MaintenanceRepository.listExpenses`, it includes refuel-owned fuel expenses, because every
 * financial total derives from the canonical expense rows. Read-only; owner and vehicle are
 * filtered explicitly and the RLS owner context is set for the transaction.
 */
export class ExpenseStatisticsRepository implements ExpenseStatisticsRepositoryPort {
  constructor(private readonly db: MBoardDatabase) {}

  async listStatisticsExpenses(ownerId: string, vehicleId: string): Promise<StatisticsExpense[]> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mboard.owner_id', ${ownerId}, true)`);
      const rows = await tx
        .select({
          id: expenses.id,
          occurredOn: expenses.occurredOn,
          occurredOnLatest: expenses.occurredOnLatest,
          category: expenses.category,
          amountCents: expenses.amountCents,
          amountPrecision: expenses.amountPrecision,
          description: expenses.description,
          eventId: expenses.eventId,
          createdAt: expenses.createdAt,
          refuelId: refuels.id,
          eventOwnershipScope: serviceEvents.ownershipScope
        })
        .from(expenses)
        .leftJoin(
          refuels,
          and(eq(refuels.ownerId, expenses.ownerId), eq(refuels.expenseId, expenses.id))
        )
        .leftJoin(
          serviceEvents,
          and(
            eq(serviceEvents.ownerId, expenses.ownerId),
            eq(serviceEvents.vehicleId, expenses.vehicleId),
            eq(serviceEvents.id, expenses.eventId)
          )
        )
        .where(and(eq(expenses.ownerId, ownerId), eq(expenses.vehicleId, vehicleId)))
        .orderBy(asc(expenses.occurredOn), asc(expenses.createdAt), asc(expenses.id));
      return rows;
    });
  }
}
