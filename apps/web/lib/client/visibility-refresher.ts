export type RefresherEnvironment = {
  isVisible(): boolean;
  onVisibilityChange(listener: () => void): () => void;
  onFocus(listener: () => void): () => void;
  setTimer(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimer(handle: ReturnType<typeof setTimeout>): void;
  now(): number;
};

export type VisibilityRefresherOptions = {
  environment: RefresherEnvironment;
  /** Periodic refresh while visible. */
  intervalMs: number;
  /** Suppresses a second resume refresh when focus and visibility events fire together. */
  resumeGapMs: number;
  refresh(): void;
  /** True while a previously started refresh is still in progress. */
  isBusy(): boolean;
};

/**
 * Refreshes on a single self-rescheduling timer only while the document is visible, refreshes once
 * when the page becomes visible again or regains focus, and never starts a refresh while one is in
 * progress. Returns a disposer that removes every timer and listener.
 */
export function startVisibilityRefresher(options: VisibilityRefresherOptions): () => void {
  const { environment } = options;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let lastRefreshAt = environment.now();

  const clear = () => {
    if (timer !== null) environment.clearTimer(timer);
    timer = null;
  };
  const schedule = () => {
    clear();
    if (disposed || !environment.isVisible()) return;
    timer = environment.setTimer(tick, options.intervalMs);
  };
  const run = () => {
    if (options.isBusy()) return;
    lastRefreshAt = environment.now();
    options.refresh();
  };
  function tick() {
    timer = null;
    if (disposed) return;
    if (environment.isVisible()) run();
    schedule();
  }
  const resume = () => {
    if (disposed) return;
    if (!environment.isVisible()) {
      clear();
      return;
    }
    if (environment.now() - lastRefreshAt >= options.resumeGapMs) run();
    schedule();
  };

  const removeVisibility = environment.onVisibilityChange(resume);
  const removeFocus = environment.onFocus(resume);
  schedule();
  return () => {
    disposed = true;
    clear();
    removeVisibility();
    removeFocus();
  };
}

export function browserRefresherEnvironment(): RefresherEnvironment {
  return {
    isVisible: () => document.visibilityState === "visible",
    onVisibilityChange(listener) {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
    onFocus(listener) {
      window.addEventListener("focus", listener);
      return () => window.removeEventListener("focus", listener);
    },
    setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimer: (handle) => clearTimeout(handle),
    now: () => Date.now()
  };
}
