/** Time as the worker's BMW code sees it, so tests can run hours of it in a moment. */
export type Clock = {
  now: () => Date;
  /** Resolves after the delay, or at once when the signal aborts. Never rejects. */
  delay: (ms: number, signal: AbortSignal) => Promise<void>;
};

export function cancellableDelay(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const onAbort = () => {
      clearTimeout(timeout);
      resolve();
    };
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export const systemClock: Clock = { now: () => new Date(), delay: cancellableDelay };
