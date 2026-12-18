"use client";
import { useEffect, useState, useTransition } from "react";
import type { AdminPage } from "@/lib/admin-pagination";

/**
 * One filtered, paged admin list. The server-rendered first page shows at once; the list
 * then fetches itself every time its tab opens, its query changes or an item changes.
 */
export function useAdminPagedList<T, F extends object>(
  initial: AdminPage<T>,
  initialFilters: F,
  /** Must be stable: define it at module level. */
  load: (filters: F, page: number) => Promise<AdminPage<T>>
) {
  // A new query object is a new request, even with the same filters and page.
  const [query, setQuery] = useState({ filters: initialFilters, page: 1 });
  const [shown, setShown] = useState({
    items: initial.items,
    hasMore: initial.hasMore,
    error: false,
  });
  const [loading, startLoading] = useTransition();

  // KeepAliveTab stops effects while the tab is hidden, so reopening it runs this again.
  useEffect(() => {
    let current = true;
    startLoading(async () => {
      try {
        const { items, hasMore } = await load(query.filters, query.page);
        if (!current) return; // A newer query, or another tab, replaced this one.
        if (items.length === 0 && query.page > 1) setQuery({ ...query, page: query.page - 1 });
        else setShown({ items, hasMore, error: false });
      } catch {
        if (current) setShown((prev) => ({ ...prev, items: [], error: true }));
      }
    });
    return () => {
      current = false;
    };
  }, [query, load]);

  return {
    items: shown.items,
    filters: query.filters,
    /** A filter change always restarts pagination. */
    setFilters: (patch: Partial<F>) =>
      setQuery((prev) => ({ filters: { ...prev.filters, ...patch }, page: 1 })),
    /** Show a completed mutation at once, then refetch the page it may have moved. */
    mutate: (update: (items: T[]) => T[]) => {
      setShown((prev) => ({ ...prev, items: update(prev.items) }));
      setQuery((prev) => ({ ...prev }));
    },
    pagination: {
      page: query.page,
      hasMore: shown.hasMore,
      loading,
      error: shown.error,
      onPage: (page: number) => setQuery((prev) => ({ ...prev, page })),
      onRetry: () => setQuery((prev) => ({ ...prev })),
    },
  };
}
