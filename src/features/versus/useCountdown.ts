import { useEffect, useRef, useState } from "react";

const TICK_MS = 250;

/**
 * Seconds left for the decision named by `key` (null: no limit). It starts over
 * when the page is shown again, so a phone that slept never loses a choice.
 */
export function useCountdown(key: string | null, seconds: number, onExpire: () => void): number | null {
  const expire = useRef(onExpire);
  useEffect(() => { expire.current = onExpire; });
  const [state, setState] = useState<{ key: string; left: number } | null>(null);
  useEffect(() => {
    if (key === null) return;
    let deadline = Date.now() + seconds * 1000;
    const tick = (): void => {
      if (document.visibilityState === "hidden") return;
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setState((previous) => previous?.key === key && previous.left === left ? previous : { key, left });
      // Repeats until the decision is stored; the server ignores duplicates.
      if (left === 0) expire.current();
    };
    const restart = (): void => {
      if (document.visibilityState === "hidden") return;
      deadline = Date.now() + seconds * 1000;
      tick();
    };
    tick();
    const timer = window.setInterval(tick, TICK_MS);
    document.addEventListener("visibilitychange", restart);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", restart);
    };
  }, [key, seconds]);
  return key !== null && state?.key === key ? state.left : null;
}
