import { expect, test, vi } from "vitest";
import {
  RevisionSignal,
  watchFocusAndOnline,
} from "~/components/sync/revision-signal";

test("focus, coming online, and becoming visible each hint, but not while hidden", () => {
  const signal = new RevisionSignal();
  const hints = vi.fn();
  signal.subscribe(hints);
  const stop = watchFocusAndOnline(signal);
  const events = [
    () => window.dispatchEvent(new Event("focus")),
    () => window.dispatchEvent(new Event("online")),
    () => document.dispatchEvent(new Event("visibilitychange")),
  ];
  for (const dispatch of events) {
    dispatch();
    expect(hints).toHaveBeenCalledExactlyOnceWith({});
    hints.mockClear();
  }

  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("hidden");
  for (const dispatch of events) dispatch();
  expect(hints).not.toHaveBeenCalled();

  stop();
  visibility.mockRestore();
  for (const dispatch of events) dispatch();
  expect(hints).not.toHaveBeenCalled();
});
