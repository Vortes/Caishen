export const SHELL_PATH = "/app";
// Middleware serves this document at the original address when signed out.
export const SIGNED_OUT_SHELL_PATH = `${SHELL_PATH}/signed-out`;
const SETTINGS_PATH = `${SHELL_PATH}/settings`;

export type Screen =
  | { type: "plan" }
  | { type: "reflect" }
  | { type: "register"; accountId: string | null }
  | { type: "loans"; loanId: string | null };

export type SettingsPage = "profile" | "appearance" | "people";

// A register is the whole history, like a bank statement, whether it shows
// one account or all of them, so it has no month to pick and its balances
// are today's.
export function showsEveryMonth(screen: Screen | null) {
  return screen?.type === "register";
}

const screenPaths: Record<Screen["type"], string> = {
  plan: SHELL_PATH,
  reflect: `${SHELL_PATH}/reflect`,
  register: `${SHELL_PATH}/accounts`,
  loans: `${SHELL_PATH}/loans`,
};

const settingsPages: Record<SettingsPage, string> = {
  profile: SETTINGS_PATH,
  appearance: `${SETTINGS_PATH}/appearance`,
  people: `${SETTINGS_PATH}/people`,
};

// Every shell address that names no account or loan. Their documents are
// built ahead; one that does name an item is built the first time it's
// opened.
export const fixedShellPaths = [
  ...Object.values(screenPaths),
  ...Object.values(settingsPages),
];

// The settings page an address shows, or null for the shell itself. The
// Partner page became People; its old address still opens it.
export function settingsPageAt(pathname: string) {
  if (pathname === `${SETTINGS_PATH}/partner`) return "people";
  const entry = Object.entries(settingsPages).find(
    ([, path]) => path === pathname,
  );
  return entry ? (entry[0] as SettingsPage) : null;
}

export function screenAt(pathname: string): Screen | null {
  if (pathname === screenPaths.plan) return { type: "plan" };
  if (pathname === screenPaths.reflect) return { type: "reflect" };
  if (pathname === screenPaths.register)
    return { type: "register", accountId: null };
  if (pathname === screenPaths.loans) return { type: "loans", loanId: null };
  const slash = pathname.lastIndexOf("/");
  const base = pathname.slice(0, slash);
  const item = pathname.slice(slash + 1);
  if (!item || (base !== screenPaths.register && base !== screenPaths.loans))
    return null;
  try {
    const id = decodeURIComponent(item);
    return base === screenPaths.register
      ? { type: "register", accountId: id }
      : { type: "loans", loanId: id };
  } catch {
    return null;
  }
}

export function screenHref(screen: Screen, search = new URLSearchParams()) {
  const query = new URLSearchParams();
  const month = search.get("month");
  if (month) query.set("month", month);
  const id =
    screen.type === "register"
      ? screen.accountId
      : screen.type === "loans"
        ? screen.loanId
        : null;
  const path =
    screenPaths[screen.type] + (id ? `/${encodeURIComponent(id)}` : "");
  return `${path}${query.size ? `?${query}` : ""}`;
}

// Settings keep the underlying address in the URL, including after a reload.
export function settingsReturnHref(search: URLSearchParams) {
  const href = search.get("returnTo");
  if (href?.startsWith(`${SHELL_PATH}`) && !href.includes("#")) {
    if (screenAt(href.split("?")[0]!)) return href;
  }
  const query = new URLSearchParams(search);
  query.delete("returnTo");
  return `${SHELL_PATH}${query.size ? `?${query}` : ""}`;
}

export function settingsHref(page: SettingsPage, returnTo: string) {
  return `${settingsPages[page]}?${new URLSearchParams({ returnTo })}`;
}
