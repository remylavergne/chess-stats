import { useEffect, useState, type Dispatch, type SetStateAction } from "react";

/** useState mirrored into localStorage: filters and view settings survive a
 * page refresh. Keys are namespaced by the caller ("chessstats.games.seen"). */
export function usePersistentState<T>(
  key: string, initial: T,
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota */ }
  }, [key, value]);
  return [value, setValue];
}
