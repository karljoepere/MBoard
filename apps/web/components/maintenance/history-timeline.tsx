"use client";

import { HISTORY_PAGE_MAX, HISTORY_PAGE_SIZE, type HistoryFilter } from "@mboard/domain";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  groupHistoryByYear,
  historyApiPath,
  historyFilterParams,
  historyHref,
  historyLoadedAnnouncement,
  historyRowView,
  historyShownLine,
  type HistoryRowSource,
  type HistoryRowView
} from "@/lib/history-presentation";
import { cn } from "@/lib/utils";

type LoadedPages = {
  rows: HistoryRowView[];
  nextCursor: string | null;
  /** The server `version` these pages were loaded against. */
  version: string;
};

type PageResponse = {
  data: HistoryRowSource[];
  meta: { nextCursor: string | null; totalCount: number; version: string };
};

function withoutDuplicates(rows: readonly HistoryRowView[]): HistoryRowView[] {
  const seen = new Set<string>();
  return rows.filter((row) => (seen.has(row.key) ? false : (seen.add(row.key), true)));
}

async function fetchPage(
  vehicleId: string,
  filterQuery: string,
  cursor: string,
  limit: number
): Promise<PageResponse> {
  const response = await fetch(historyApiPath(vehicleId, filterQuery, cursor, limit), {
    cache: "no-store",
    headers: { accept: "application/json" }
  });
  if (!response.ok) throw new Error(`History page request failed (${response.status}).`);
  return (await response.json()) as PageResponse;
}

/**
 * The owner timeline (M5d): grouped under sticky year headings, 20 entries at a time with a
 * "Show more" button at the end. The server renders the first page; later pages come from the
 * paginated History API and keep their place when an entry is selected (a soft navigation). When
 * a refresh reports a different `version` (an entry was added, edited or deleted), the pages
 * loaded so far are fetched again so no stale row stays visible.
 */
export function HistoryTimeline({
  vehicleId,
  filter,
  initialRows,
  initialNextCursor,
  totalCount,
  version,
  selectedKey
}: {
  vehicleId: string;
  filter: HistoryFilter;
  initialRows: HistoryRowView[];
  initialNextCursor: string | null;
  totalCount: number;
  version: string;
  selectedKey: string | null;
}) {
  const [loaded, setLoaded] = useState<LoadedPages | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const focusKey = useRef<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const headingPrefix = useId();
  const shownId = useId();
  // A string, so effects do not re-run for every new (but equal) filter object from the server.
  const filterQuery = historyFilterParams(filter).toString();

  // Without a next page on the server's first page there is nothing beyond it to show.
  const extraRows = initialNextCursor === null ? [] : (loaded?.rows ?? []);
  const rows = withoutDuplicates([...initialRows, ...extraRows]);
  const nextCursor = loaded && initialNextCursor !== null ? loaded.nextCursor : initialNextCursor;

  // Reload stale pages after the timeline changed (refresh after a create, edit or delete).
  useEffect(() => {
    if (!loaded || loaded.version === version || initialNextCursor === null) return;
    let cancelled = false;
    const limit = Math.min(Math.max(loaded.rows.length, HISTORY_PAGE_SIZE), HISTORY_PAGE_MAX);
    fetchPage(vehicleId, filterQuery, initialNextCursor, limit)
      .then((page) => {
        if (cancelled) return;
        setLoaded({
          rows: page.data.map(historyRowView),
          nextCursor: page.meta.nextCursor,
          version
        });
      })
      .catch(() => {
        if (cancelled) return;
        setLoaded(null);
      });
    return () => {
      cancelled = true;
    };
  }, [filterQuery, initialNextCursor, loaded, vehicleId, version]);

  // When "Show more" loaded the last page its button disappears; focus the first new entry.
  useEffect(() => {
    const key = focusKey.current;
    if (!key) return;
    focusKey.current = null;
    listRef.current?.querySelector<HTMLElement>(`[data-entry-key="${CSS.escape(key)}"]`)?.focus();
  });

  async function showMore() {
    if (!nextCursor || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const page = await fetchPage(vehicleId, filterQuery, nextCursor, HISTORY_PAGE_SIZE);
      const added = page.data
        .map(historyRowView)
        .filter((row) => !rows.some((shown) => shown.key === row.key));
      const shown = rows.length + added.length;
      setLoaded((current) => ({
        rows: withoutDuplicates([...(current?.rows ?? []), ...added]),
        nextCursor: page.meta.nextCursor,
        version
      }));
      setAnnouncement(historyLoadedAnnouncement(added.length, shown, page.meta.totalCount));
      if (page.meta.nextCursor === null) focusKey.current = added[0]?.key ?? null;
    } catch {
      setFailed(true);
      setAnnouncement("");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div data-testid="history-timeline">
      <ol ref={listRef} aria-label="History timeline" className="min-w-0 space-y-3">
        {groupHistoryByYear(rows).map((group) => {
          const headingId = `${headingPrefix}-${group.year}`;
          return (
            <li key={group.year} className="min-w-0">
              {/*
               * Sticky within this year's item, so the next year's heading pushes it away. It
               * sticks below the phone header, at the top of the viewport on tablets and at the
               * top of the scrolling list pane from 1024 px.
               */}
              <h2
                id={headingId}
                data-testid="history-year"
                className="sticky top-16 z-10 -mx-1 bg-background/95 px-1 py-1.5 text-sm font-semibold tabular-nums text-muted backdrop-blur md:top-0"
              >
                {group.year}
              </h2>
              <ol aria-labelledby={headingId} className="mt-1 min-w-0 space-y-2">
                {group.rows.map((row) => {
                  const active = row.key === selectedKey;
                  return (
                    <li key={row.key}>
                      <Link
                        href={historyHref(filter, row.key)}
                        aria-current={active ? "true" : undefined}
                        data-testid="history-entry"
                        data-entry-key={row.key}
                        className={cn(
                          "block min-w-0 rounded-2xl border border-border bg-surface/80 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          active && "border-accent"
                        )}
                      >
                        <span className="block text-xs text-muted">{row.date}</span>
                        {/* Clamped visually only; the full title stays in the accessible name. */}
                        <span className="line-clamp-2 break-words font-medium">{row.title}</span>
                        <span className="block break-words text-xs text-muted">{row.meta}</span>
                      </Link>
                    </li>
                  );
                })}
              </ol>
            </li>
          );
        })}
      </ol>
      {totalCount > HISTORY_PAGE_SIZE || nextCursor ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          {nextCursor ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => void showMore()}
              aria-disabled={loading}
              aria-describedby={shownId}
              data-testid="history-show-more"
            >
              {loading ? "Loading…" : "Show more"}
            </Button>
          ) : null}
          <p id={shownId} data-testid="history-shown" className="text-xs text-muted">
            {historyShownLine(rows.length, totalCount)}
          </p>
        </div>
      ) : null}
      {failed ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          More entries could not be loaded. Check the connection and try again.
        </p>
      ) : null}
      <p aria-live="polite" data-testid="history-announcement" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
