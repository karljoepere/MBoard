import { describe, expect, it } from "vitest";

import { startVisibilityRefresher, type RefresherEnvironment } from "./visibility-refresher";

function fakeEnvironment() {
  let clock = 0;
  let visible = true;
  let nextHandle = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const visibilityListeners = new Set<() => void>();
  const focusListeners = new Set<() => void>();
  const environment: RefresherEnvironment = {
    isVisible: () => visible,
    onVisibilityChange(listener) {
      visibilityListeners.add(listener);
      return () => visibilityListeners.delete(listener);
    },
    onFocus(listener) {
      focusListeners.add(listener);
      return () => focusListeners.delete(listener);
    },
    setTimer(callback, delayMs) {
      const handle = nextHandle++;
      timers.set(handle, { at: clock + delayMs, callback });
      return handle as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer(handle) {
      timers.delete(handle as unknown as number);
    },
    now: () => clock
  };
  return {
    environment,
    timers,
    visibilityListeners,
    focusListeners,
    advance(ms: number) {
      const target = clock + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= target)
          .sort(([, a], [, b]) => a.at - b.at)[0];
        if (!due) break;
        clock = due[1].at;
        timers.delete(due[0]);
        due[1].callback();
      }
      clock = target;
    },
    setVisible(value: boolean) {
      visible = value;
      visibilityListeners.forEach((listener) => listener());
    },
    focus() {
      focusListeners.forEach((listener) => listener());
    }
  };
}

function start(fake: ReturnType<typeof fakeEnvironment>, busy = () => false) {
  let refreshes = 0;
  const dispose = startVisibilityRefresher({
    environment: fake.environment,
    intervalMs: 60_000,
    resumeGapMs: 2_000,
    isBusy: busy,
    refresh: () => {
      refreshes += 1;
    }
  });
  return { dispose, count: () => refreshes };
}

describe("visibility-gated Overview refresher", () => {
  it("refreshes every interval only while visible and keeps a single timer", () => {
    const fake = fakeEnvironment();
    const refresher = start(fake);
    expect(refresher.count()).toBe(0);
    fake.advance(60_000);
    expect(refresher.count()).toBe(1);
    expect(fake.timers.size).toBe(1);
    fake.advance(120_000);
    expect(refresher.count()).toBe(3);
    expect(fake.timers.size).toBe(1);
  });

  it("stops while hidden and refreshes once when visible again", () => {
    const fake = fakeEnvironment();
    const refresher = start(fake);
    fake.setVisible(false);
    expect(fake.timers.size).toBe(0);
    fake.advance(10 * 60_000);
    expect(refresher.count()).toBe(0);
    fake.setVisible(true);
    expect(refresher.count()).toBe(1);
    expect(fake.timers.size).toBe(1);
  });

  it("refreshes once on focus and coalesces focus plus visibility events", () => {
    const fake = fakeEnvironment();
    const refresher = start(fake);
    fake.advance(30_000);
    fake.setVisible(true);
    fake.focus();
    expect(refresher.count()).toBe(1);
    fake.advance(1_000);
    fake.focus();
    expect(refresher.count()).toBe(1);
  });

  it("never starts a refresh while the previous one is still in progress", () => {
    const fake = fakeEnvironment();
    let busy = false;
    const refresher = start(fake, () => busy);
    fake.advance(60_000);
    expect(refresher.count()).toBe(1);
    busy = true;
    fake.advance(60_000);
    fake.advance(5_000);
    fake.focus();
    expect(refresher.count()).toBe(1);
    busy = false;
    fake.advance(60_000);
    expect(refresher.count()).toBe(2);
  });

  it("removes every timer and listener on dispose", () => {
    const fake = fakeEnvironment();
    const refresher = start(fake);
    refresher.dispose();
    expect(fake.timers.size).toBe(0);
    expect(fake.visibilityListeners.size).toBe(0);
    expect(fake.focusListeners.size).toBe(0);
    fake.advance(10 * 60_000);
    expect(refresher.count()).toBe(0);
  });
});
