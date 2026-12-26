import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type * as NextNavigation from "next/navigation";
import type { ReactNode } from "react";
import { takeOracleFailures } from "../change-set-oracle";

// Finding what a render shows waits longer than Testing Library's 1s
// default, which a loaded machine exceeds.
configure({ asyncUtilTimeout: 5_000 });

// The component boundary excludes Clerk and the browser layout engine.
// No browser process, application server, or database is started here.
vi.mock("@clerk/nextjs", () => {
  // The owner as Clerk loads them, with the fields the app reads: a name,
  // one verified email, a password, and no profile photo, so the sidebar
  // shows an initial.
  const email = {
    id: "idn_owner",
    emailAddress: "owner@example.com",
    verification: { status: "verified", strategy: "email_code" },
  };
  const user = {
    id: "owner",
    firstName: "Olivia",
    lastName: "Owner",
    fullName: "Olivia Owner",
    primaryEmailAddressId: email.id,
    primaryEmailAddress: email,
    emailAddresses: [email],
    passwordEnabled: true,
    externalAccounts: [],
    hasImage: false,
    imageUrl: "https://img.clerk.com/default-avatar",
  };
  const clerk = {
    user,
    session: {
      id: "sess_owner",
      status: "active",
      user,
      getToken: () => Promise.resolve("session-token"),
    },
    signOut: () => Promise.resolve(),
  };
  return {
    // Clerk mounts the interactive form in the browser.
    SignIn: ({ fallback }: { fallback: ReactNode }) => fallback,
    useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "owner" }),
    useUser: () => ({ isLoaded: true, isSignedIn: true, user }),
    useClerk: () => clerk,
    // Nothing here asks to verify the user again, so an action runs as is.
    useReverification: <A extends unknown[], R>(action: (...args: A) => R) =>
      action,
  };
});

vi.mock("next/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof NextNavigation>();
  const { useSyncExternalStore } = await import("react");
  const subscribe = (notify: () => void) => {
    window.addEventListener("popstate", notify);
    return () => window.removeEventListener("popstate", notify);
  };
  return {
    ...actual,
    usePathname: () =>
      useSyncExternalStore(subscribe, () => window.location.pathname),
    useSearchParams: () =>
      new URLSearchParams(
        useSyncExternalStore(subscribe, () => window.location.search),
      ),
  };
});

const scrollIntoView = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "scrollIntoView",
);

beforeEach(() => {
  window.history.replaceState(null, "", "/app");
  // Next's navigation hooks follow both native history methods.
  for (const method of ["pushState", "replaceState"] as const) {
    const original = window.history[method].bind(window.history);
    vi.spyOn(window.history, method).mockImplementation((...args) => {
      original(...args);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
  }
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-20T19:00:00Z"));
  localStorage.clear();
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: media === "(pointer: fine)",
    media,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {
        return undefined;
      }
      unobserve() {
        return undefined;
      }
      disconnect() {
        return undefined;
      }
    },
  );
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  // Interface code can catch a failed command, so the change-set oracle's
  // failures are checked after each test.
  try {
    expect(takeOracleFailures()).toEqual([]);
  } finally {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (scrollIntoView)
      Object.defineProperty(
        Element.prototype,
        "scrollIntoView",
        scrollIntoView,
      );
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});
