"use client";

import { REFUEL_PAGE_MAX, REFUEL_PAGE_SIZE, type FuelGrade } from "@mboard/domain";
import { useEffect, useId, useRef, useState } from "react";

import { ChainBadge } from "@/components/fuel/chain-badge";
import { DeleteRefuelButton, EditRefuelLauncher } from "@/components/fuel/launchers";
import { Button } from "@/components/ui/button";
import type { StationOption } from "@/lib/client/fuel-forms";
import { refuelDraft, type RefuelFormProps } from "@/lib/fuel-context";
import {
  formatEuroCents,
  formatPricePerLitre,
  formatRefuelLitres,
  formatRefuelTime,
  fuelGradeLabel,
  fuelStationName,
  refuelListApiPath,
  refuelName
} from "@/lib/fuel-presentation";

/** One refuel as the list shows it (plain JSON: the time is an ISO string). */
export type RefuelRow = {
  id: string;
  refuelledAt: string;
  station: StationOption;
  grade: FuelGrade;
  litres: number;
  totalCents: number;
  priceMilli: number;
  updatedAt: string;
};

type PageResponse = {
  data: RefuelRow[];
  meta: { nextCursor: string | null; totalCount: number; version: string };
};

type LoadedPages = { rows: RefuelRow[]; nextCursor: string | null; version: string };

function plainRow(row: RefuelRow): RefuelRow {
  return {
    id: row.id,
    refuelledAt: row.refuelledAt,
    station: { id: row.station.id, chain: row.station.chain, location: row.station.location },
    grade: row.grade,
    litres: row.litres,
    totalCents: row.totalCents,
    priceMilli: row.priceMilli,
    updatedAt: row.updatedAt
  };
}

function withoutDuplicates(rows: readonly RefuelRow[]): RefuelRow[] {
  const seen = new Set<string>();
  return rows.filter((row) => (seen.has(row.id) ? false : (seen.add(row.id), true)));
}

async function fetchPage(
  vehicleId: string,
  year: number | null,
  cursor: string,
  limit: number
): Promise<PageResponse> {
  const response = await fetch(refuelListApiPath(vehicleId, year, cursor, limit), {
    cache: "no-store",
    headers: { accept: "application/json" }
  });
  if (!response.ok) throw new Error(`Refuel page request failed (${response.status}).`);
  const page = (await response.json()) as PageResponse;
  return { data: page.data.map(plainRow), meta: page.meta };
}

/** The refuel's name in labels: "2 Apr 2026, 18:40, Circle K Kvissentali". */
export function refuelRowLabel(row: RefuelRow): string {
  return refuelName(row.refuelledAt, row.station);
}

function RefuelItem({ row, context }: { row: RefuelRow; context: RefuelFormProps }) {
  const label = refuelRowLabel(row);
  const editable = context.options.supported;
  return (
    <li
      className="min-w-0 rounded-2xl border border-border bg-surface/80 p-3 sm:flex sm:items-center sm:gap-3"
      data-testid="refuel-row"
      data-refuel-id={row.id}
      tabIndex={-1}
    >
      {/* Phones: actions on their own line below; from 640 px they follow the amount. */}
      <div className="flex min-w-0 items-start gap-3 sm:flex-1 sm:items-center">
        <ChainBadge chain={row.station.chain} />
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted">{formatRefuelTime(row.refuelledAt)}</p>
          <p className="break-words font-medium">{fuelStationName(row.station)}</p>
          <p className="text-xs text-muted tabular-nums">
            {fuelGradeLabel(row.grade)} · {formatRefuelLitres(row.litres)} ·{" "}
            {formatPricePerLitre(row.priceMilli)}
          </p>
        </div>
        <p className="shrink-0 text-right font-semibold tabular-nums">
          {formatEuroCents(row.totalCents)}
        </p>
      </div>
      {editable ? (
        <div className="mt-2 flex flex-wrap justify-end gap-2 sm:mt-0 sm:shrink-0">
          <EditRefuelLauncher
            context={context}
            initial={{ id: row.id, ...refuelDraft(row) }}
            label={label}
          />
          <DeleteRefuelButton vehicleId={context.vehicleId} refuelId={row.id} label={label} />
        </div>
      ) : null}
    </li>
  );
}

function shownLine(shown: number, total: number): string {
  return `Showing ${shown.toLocaleString("en-GB")} of ${total.toLocaleString("en-GB")} refuels`;
}

/**
 * The refuels under the year filter, newest first, 20 at a time with "Show more" (the History
 * pattern). The server renders the first page; when a refresh reports a different `version` (a
 * refuel was added, edited or deleted, or a station renamed) the loaded pages are fetched again.
 */
export function RefuelList({
  context,
  year,
  initialRows,
  initialNextCursor,
  totalCount,
  version
}: {
  context: RefuelFormProps;
  year: number | null;
  initialRows: RefuelRow[];
  initialNextCursor: string | null;
  totalCount: number;
  version: string;
}) {
  const vehicleId = context.vehicleId;
  const [loaded, setLoaded] = useState<LoadedPages | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const focusId = useRef<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const shownId = useId();

  const extraRows = initialNextCursor === null ? [] : (loaded?.rows ?? []);
  const rows = withoutDuplicates([...initialRows, ...extraRows]);
  const nextCursor = loaded && initialNextCursor !== null ? loaded.nextCursor : initialNextCursor;

  useEffect(() => {
    if (!loaded || loaded.version === version || initialNextCursor === null) return;
    let cancelled = false;
    const limit = Math.min(Math.max(loaded.rows.length, REFUEL_PAGE_SIZE), REFUEL_PAGE_MAX);
    fetchPage(vehicleId, year, initialNextCursor, limit)
      .then((page) => {
        if (!cancelled) setLoaded({ rows: page.data, nextCursor: page.meta.nextCursor, version });
      })
      .catch(() => {
        if (!cancelled) setLoaded(null);
      });
    return () => {
      cancelled = true;
    };
  }, [initialNextCursor, loaded, vehicleId, version, year]);

  // When "Show more" loaded the last page its button disappears; focus the first new refuel.
  useEffect(() => {
    const id = focusId.current;
    if (!id) return;
    focusId.current = null;
    listRef.current?.querySelector<HTMLElement>(`[data-refuel-id="${CSS.escape(id)}"]`)?.focus();
  });

  async function showMore() {
    if (!nextCursor || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const page = await fetchPage(vehicleId, year, nextCursor, REFUEL_PAGE_SIZE);
      const added = page.data.filter((row) => !rows.some((shown) => shown.id === row.id));
      setLoaded((current) => ({
        rows: withoutDuplicates([...(current?.rows ?? []), ...added]),
        nextCursor: page.meta.nextCursor,
        version
      }));
      setAnnouncement(
        `${added.length} more refuel${added.length === 1 ? "" : "s"} loaded. ${shownLine(rows.length + added.length, page.meta.totalCount)}.`
      );
      if (page.meta.nextCursor === null) focusId.current = added[0]?.id ?? null;
    } catch {
      setFailed(true);
      setAnnouncement("");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div data-testid="refuel-list">
      <ul ref={listRef} aria-label="Refuels" className="min-w-0 space-y-2">
        {rows.map((row) => (
          <RefuelItem key={row.id} row={row} context={context} />
        ))}
      </ul>
      {totalCount > REFUEL_PAGE_SIZE || nextCursor ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          {nextCursor ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => void showMore()}
              aria-disabled={loading}
              aria-describedby={shownId}
              data-testid="refuel-show-more"
            >
              {loading ? "Loading…" : "Show more"}
            </Button>
          ) : null}
          <p id={shownId} data-testid="refuel-shown" className="text-xs text-muted">
            {shownLine(rows.length, totalCount)}
          </p>
        </div>
      ) : null}
      {failed ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          More refuels could not be loaded. Check the connection and try again.
        </p>
      ) : null}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
