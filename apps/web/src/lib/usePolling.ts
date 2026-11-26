"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Fetches once, then re-fetches every `intervalMs` only while `shouldPoll(data)` is true
 * (i.e. something is queued/extracting). Idle pages make no requests.
 */
export function usePolling<T>(fetcher: () => Promise<T>, shouldPoll: (data: T) => boolean, intervalMs = 2000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const refresh = useCallback(async () => {
    try {
      const next = await fetcherRef.current();
      setData(next);
      setError(null);
      return next;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const active = data !== null && shouldPoll(data);
  useEffect(() => {
    if (!active && error === null) return;
    const t = setInterval(() => void refresh(), intervalMs);
    return () => clearInterval(t);
  }, [active, error, intervalMs, refresh]);

  return { data, setData, error, refresh };
}
