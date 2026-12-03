import { act } from "@testing-library/react";
import { vi } from "vitest";

/**
 * Puts the page's timers on a clock the test can move. The clock still runs
 * on its own, so everything else proceeds as usual. Call it before the page
 * starts the timer the test is about.
 */
export function controlClock() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "Date"],
    shouldAdvanceTime: true,
  });
  vi.setSystemTime(new Date("2026-10-20T19:00:00Z"));
}

/** Lets a stretch of the page's time pass at once. */
export const pass = (milliseconds: number) =>
  act(() => vi.advanceTimersByTimeAsync(milliseconds));
