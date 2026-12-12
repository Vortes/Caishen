// The person Clerk last confirmed in this browser, kept for the next visit
// (see useSessionUser), with how the shell names and pictures them and
// their partner, so neither changes on screen when Clerk and the server
// answer. Storage can be missing or refuse (some private windows); then no
// one is remembered and the shell waits for Clerk, as it does on a first
// visit.

export const REMEMBERED_USER_KEY = "caishen.session-user";
const FACES_KEY = "caishen.session-faces";

export function rememberedUser(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return localStorage.getItem(REMEMBERED_USER_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Null forgets them, and their faces. */
export function rememberUser(userId: string | null) {
  try {
    if (userId) localStorage.setItem(REMEMBERED_USER_KEY, userId);
    else {
      localStorage.removeItem(REMEMBERED_USER_KEY);
      localStorage.removeItem(FACES_KEY);
    }
  } catch {
    // Nothing is remembered; the next visit waits for Clerk.
  }
}

export type Faces = {
  /** The signed-in person, as Clerk names them. */
  name?: string | null;
  imageUrl?: string | null;
  /** Their partner, as the budget's overview names them. */
  partnerFirstName?: string | null;
  partnerImageUrl?: string | null;
};

/** What was last known of `userId`; nothing for anyone else. */
export function rememberedFaces(userId: string | null | undefined): Faces {
  if (typeof window === "undefined" || !userId) return {};
  try {
    const { userId: owner, ...faces } = JSON.parse(
      localStorage.getItem(FACES_KEY) ?? "{}",
    ) as Faces & { userId?: string };
    return owner === userId ? faces : {};
  } catch {
    return {};
  }
}

export function rememberFaces(userId: string, faces: Faces) {
  try {
    localStorage.setItem(
      FACES_KEY,
      JSON.stringify({ ...rememberedFaces(userId), ...faces, userId }),
    );
  } catch {
    // The shell shows its fallbacks until Clerk and the server answer.
  }
}
