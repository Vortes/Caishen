"use client";

import {
  ChevronRightIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PlusIcon,
} from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMediaQuery } from "~/components/shared/use-media-query";
import { AccountSummary, isTyping, SearchField } from "./account";
import {
  AccountStatusDialog,
  AccountStatusProvider,
  InactiveAccountSummary,
  type AccountStatusContext,
  type AccountStatusActions,
  type AccountStatusRequest,
} from "./account-status";
import type { Reconciling } from "./reconcile";
import {
  AddCategoryProvider,
  type AddCategory,
  type Added,
} from "./add-category";
import { AppearanceSettings } from "./appearance";
import { PeopleSettings } from "~/components/settings/people";
import { ProfileSettings } from "~/components/settings/profile";
import { Inspector } from "./inspector";
import { MonthNav } from "./month-picker";
import { findPalette, paletteVars } from "./palettes";
import { isCounterparty } from "~/domain/engine";
import { isPartnerLedger } from "~/domain/partner-ledger";
import type { Category, ShellData } from "./model";
import { MoveMoneyProvider, type MoveMoney } from "./move-money";
import { TargetEditingProvider, type TargetEditing } from "./target-editor";
import { PlanViews } from "./plan-views";
import { ShellDataProvider } from "./shell-data";
import {
  TransactionEntryProvider,
  useTransactionEntryController,
  type TransactionEntry,
  type TransactionSaver,
} from "./transaction-entry";
import { Button } from "~/components/ui/button";
import { Card } from "~/components/ui/card";
import { IconButton } from "~/components/ui/icon-button";
import { SurfaceProvider } from "~/components/ui/surface";
import { Tooltip } from "~/components/ui/tooltip";
import { SettingsNav, Sidebar } from "./sidebar";
import { usePanelLimits } from "./panel-widths";
import { usePanel, type PanelState } from "./use-panel";
import { LoansView, PlanView, RegisterView } from "./views";
import type { Way } from "~/components/ui/action-bar";
import {
  PersonFilters,
  PersonRegister,
  type LedgerFilters,
} from "./person-register";
import type { Highlight } from "./reflect/chart-utils";
import { SpendingList, SpendingListSkeleton } from "./reflect/spending-list";
import { ReflectFilters } from "./reflect/filters";
import { ReflectView } from "./reflect/reflect-view";
import {
  defaultFilters,
  levelOf,
  type DrillPath,
  type Grouping,
  type ReflectFilters as Filters,
  type ReportKind,
} from "./reflect/report";
import { useSpendingReport } from "./reflect/use-spending-report";
import {
  defaults,
  INSPECTOR,
  readSettings,
  SIDEBAR,
  STORAGE_KEY,
  type Settings,
} from "./settings";
import {
  settingsPageAt,
  settingsHref,
  settingsReturnHref,
  screenAt,
  screenHref,
  SHELL_PATH,
  showsEveryMonth,
  type Screen,
  type SettingsPage,
} from "~/components/workspace/routes";
import styles from "./shell.module.css";
import type { UpdatePreferences } from "~/components/entry/profile-preferences";

export const settingsTitles: Record<SettingsPage, string> = {
  profile: "Profile",
  appearance: "Appearance",
  people: "People",
};

export function SettingsHeading({ page }: { page: SettingsPage }) {
  return (
    <div className={styles.titleGroup}>
      <span className={styles.crumb}>Settings</span>
      <ChevronRightIcon
        size={12}
        className={styles.crumbSeparator}
        aria-hidden
      />
      <h1 className={styles.headerTitle}>{settingsTitles[page]}</h1>
    </div>
  );
}

// A panel nobody has resized fills the window's cap; a resized one keeps its
// width up to the cap. Resetting a panel saves the default width, which reads
// as never resized.
function shownWidth(saved: number, defaultWidth: number, cap: number | null) {
  if (cap === null) return saved;
  return saved === defaultWidth ? cap : Math.min(saved, cap);
}

// A toggle keeps the saved width; only a resize replaces it. The panel can
// show narrower than saved on a smaller screen.
function keepSavedWidth(
  saved: PanelState,
  next: PanelState,
  shown: number,
): PanelState {
  return {
    width: next.width === shown ? saved.width : next.width,
    collapsed: next.collapsed,
  };
}

export function AppShell({
  data,
  onMonthChange,
  moveMoney,
  categoryAdder,
  transactionSaver,
  targetEditing,
  renameBudget,
  updatePreferences,
  reconciling,
  accountStatus,
  overlays,
}: {
  data: ShellData;
  onMonthChange: (month: string) => void;
  moveMoney: MoveMoney;
  categoryAdder: CategoryAdder;
  transactionSaver: TransactionSaver;
  targetEditing: TargetEditing;
  // Returns why the rename can't run yet, or null once it's sent.
  renameBudget: (name: string) => string | null;
  updatePreferences: UpdatePreferences;
  reconciling: Reconciling;
  accountStatus: AccountStatusActions;
  // Dialogs and the ToastRegion, rendered inside the themed root.
  overlays: ReactNode;
}) {
  const { accounts } = data;
  const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null);
  // The shell mounts on the client once the budget arrives, so it starts
  // from the saved layout the loading skeleton already showed.
  const [settings, setSettings] = useState<Settings>(readSettings);
  const [ready, setReady] = useState(false);
  const pathname = usePathname() ?? SHELL_PATH;
  const searchParams = useSearchParams();
  const search = new URLSearchParams(searchParams?.toString());
  const settingsPage = settingsPageAt(pathname);
  const settingsOpen = settingsPage !== null;
  const returnHref = settingsReturnHref(search);
  const budgetAddress = new URL(
    settingsOpen ? returnHref : `${pathname}?${search}`,
    window.location.origin,
  );
  const budgetHref = `${budgetAddress.pathname}${budgetAddress.search}`;
  const budgetPathname = budgetAddress.pathname;
  const screen = useMemo<Screen>(
    () => screenAt(budgetPathname) ?? { type: "plan" },
    [budgetPathname],
  );
  const account =
    screen.type === "register"
      ? accounts.find((item) => item.id === screen.accountId)
      : undefined;
  const everyMonth = showsEveryMonth(screen);
  // A register shows today, so links out of it return to the
  // month the address kept.
  const addressMonth =
    (everyMonth ? budgetAddress.searchParams.get("month") : null) ??
    data.month.key;
  // A person's account fills from shares, repayments, and settlements, not
  // from entries or bank statements. An archived or excluded account only
  // reads.
  const recordable =
    screen.type === "register" &&
    !(account && (isCounterparty(account) || account.inactive));
  // All accounts adds up the accounts in the budget.
  const activeAccounts = useMemo(
    () => accounts.filter((item) => !item.inactive),
    [accounts],
  );
  const [statusRequest, setStatusRequest] =
    useState<AccountStatusRequest | null>(null);
  const accountStatusContext: AccountStatusContext = {
    ...accountStatus,
    request: (accountId, status) => setStatusRequest({ accountId, status }),
  };
  const [reportKind, setReportKind] = useState<ReportKind>("breakdown");
  const [filters, setFilters] = useState<Filters>(defaultFilters);
  const [path, setPath] = useState<DrillPath>({});
  const [grouping, setGrouping] = useState<Grouping>("categories");
  const spending = useSpendingReport({
    data,
    filters,
    path,
    grouping,
    enabled: screen.type === "reflect",
  });
  // Pointing at a chart item, in the chart or in either list, spotlights it
  // everywhere it appears.
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const highlight: Highlight = {
    id: highlighted,
    set: setHighlighted,
    drill: (next) => {
      setHighlighted(null);
      setPath(next);
    },
  };
  const routeSelection =
    screen.type === "loans"
      ? screen.loanId
      : budgetAddress.searchParams.get("transaction");
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const id = routeSelection;
    if (screen.type === "loans") return id;
    return id && data.transactions.some((item) => item.id === id) ? id : null;
  });
  const [checked, setChecked] = useState<string[]>(() =>
    screen.type === "register" && selectedId ? [selectedId] : [],
  );
  // Unchecking the selected row deselects it, as clicking it again does.
  const check = (ids: string[], value: boolean) => {
    if (value) {
      setChecked((current) => [...new Set([...current, ...ids])]);
      return;
    }
    const removed = new Set(ids);
    if (selectedId && removed.has(selectedId)) setSelectedId(null);
    setChecked((current) => current.filter((id) => !removed.has(id)));
  };
  const reviewOnly =
    !account?.inactive && budgetAddress.searchParams.get("view") === "review";
  const routeQuery = budgetAddress.searchParams.get("q") ?? "";
  // Keep the input responsive while Next applies its URL transition.
  const [query, setQuery] = useState(routeQuery);
  const deferredQuery = useDeferredValue(query);
  const registerPath = budgetAddress.pathname;
  useEffect(() => setQuery(routeQuery), [registerPath, routeQuery]);
  // Keep the ledger filters with the person they were chosen for.
  const [narrowed, setNarrowed] = useState<{
    accountId: string;
    filters: LedgerFilters;
  } | null>(null);
  const partnerLedger = account && isPartnerLedger(account);
  const ledgerFilters =
    partnerLedger && narrowed?.accountId === account.id ? narrowed.filters : {};
  // Transient selections and filters belong to the address they were opened on.
  const selectionSearch = new URLSearchParams(budgetAddress.searchParams);
  selectionSearch.delete("month");
  const selectionAddress = `${budgetAddress.pathname}?${selectionSearch}`;
  const previousAddress = useRef(selectionAddress);
  useEffect(() => {
    if (previousAddress.current === selectionAddress) return;
    previousAddress.current = selectionAddress;
    setSelectedId(routeSelection);
    setChecked(
      routeSelection && screen.type === "register" ? [routeSelection] : [],
    );
  }, [selectionAddress, routeSelection, screen.type]);
  const [addingGroup, setAddingGroup] = useState(false);
  const [revealed, setRevealed] = useState<Added | null>(null);
  const [cameFrom, setCameFrom] = useState<{
    href: string;
    accountId: string;
    categoryId: string;
    name: string;
  } | null>(null);
  // Below this width both panels float over the content instead of
  // taking space from it, and start closed.
  const narrow = useMediaQuery("(max-width: 860px)");
  // A phone is too narrow for the details panel's saved width.
  const phone = useMediaQuery("(max-width: 560px)");
  const [drawer, setDrawer] = useState({ sidebar: false, inspector: false });
  // Linear-style peek: with the sidebar collapsed, hovering the left edge or
  // the sidebar button floats it over the content until the pointer leaves.
  // Where the sidebar can't be pinned, clicking the button holds the peek
  // open until it's dismissed.
  const [peek, setPeek] = useState<"hover" | "held" | null>(null);
  const peekTimer = useRef<number | undefined>(undefined);
  const openPeek = () => {
    window.clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(
      () => setPeek((current) => current ?? "hover"),
      250,
    );
  };
  const closePeek = () => {
    window.clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(
      () => setPeek((current) => (current === "held" ? current : null)),
      200,
    );
  };
  const holdPeek = useCallback(() => {
    window.clearTimeout(peekTimer.current);
    setPeek("held");
  }, []);
  const dismissPeek = useCallback(() => {
    window.clearTimeout(peekTimer.current);
    setPeek(null);
  }, []);

  // Enable transitions only after the first paint, so a saved collapsed
  // state doesn't animate on load.
  useEffect(() => {
    requestAnimationFrame(() => setReady(true));
  }, []);

  // With overlay scrollbars, the main list shows its scrollbar only while
  // it scrolls. Firefox flashes it whenever the list first lays out or
  // resizes: on load, and as a side panel moves.
  useEffect(() => {
    if (!rootElement) return;
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:absolute;visibility:hidden;width:50px;overflow:scroll";
    rootElement.append(probe);
    const overlay = probe.offsetWidth === probe.clientWidth;
    probe.remove();
    if (!overlay) return;
    rootElement.dataset.overlayScrollbars = "";
    const timers = new Map<HTMLElement, number>();
    const listOf = (target: EventTarget | null) =>
      target instanceof HTMLElement && target.matches(`.${styles.content}`)
        ? target
        : null;
    // Kept past the scroll for the browser's own fade, then hidden again.
    const show = (list: HTMLElement, hideAfter: number | null) => {
      list.dataset.scrolling = "";
      window.clearTimeout(timers.get(list));
      if (hideAfter === null) {
        timers.delete(list);
        return;
      }
      timers.set(
        list,
        window.setTimeout(() => {
          timers.delete(list);
          delete list.dataset.scrolling;
        }, hideAfter),
      );
    };
    const onScroll = (event: Event) => {
      const list = listOf(event.target);
      if (list) show(list, 1000);
    };
    // A press on the showing list itself, not a row, is on its scrollbar: it
    // stays while the thumb is held.
    let held: HTMLElement | null = null;
    const onPointerDown = (event: PointerEvent) => {
      const list = listOf(event.target);
      held = list && "scrolling" in list.dataset ? list : null;
      if (held) show(held, null);
    };
    const onPointerUp = () => {
      if (held) show(held, 1000);
      held = null;
    };
    rootElement.addEventListener("scroll", onScroll, true);
    rootElement.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      delete rootElement.dataset.overlayScrollbars;
      rootElement.removeEventListener("scroll", onScroll, true);
      rootElement.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [rootElement]);

  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // With storage blocked, layout changes still apply to this tab.
    }
  }, [settings, ready]);

  // The window width caps the panels. A saved width above the cap shows at
  // the cap but stays saved, so a wider screen gets it back.
  const limits = usePanelLimits();
  const sidebarMax = limits.sidebarMax ?? SIDEBAR.max;
  const inspectorMax = limits.inspectorMax ?? INSPECTOR.max;
  const sidebarWidth = shownWidth(
    settings.sidebar.width,
    SIDEBAR.defaultWidth,
    limits.sidebarMax,
  );
  const inspectorWidth = shownWidth(
    settings.inspector.width,
    INSPECTOR.defaultWidth,
    limits.inspectorMax,
  );
  const peekOnly = !narrow && limits.peekOnly;
  const sidebarState = narrow
    ? { width: sidebarWidth, collapsed: !drawer.sidebar }
    : peekOnly
      ? { width: sidebarWidth, collapsed: true }
      : { ...settings.sidebar, width: sidebarWidth };
  const inspectorState = narrow
    ? {
        width: phone ? INSPECTOR.min : inspectorWidth,
        collapsed: !drawer.inspector,
      }
    : { ...settings.inspector, width: inspectorWidth };

  const sidebar = usePanel({
    side: "left",
    defaultWidth: SIDEBAR.defaultWidth,
    min: Math.min(SIDEBAR.min, sidebarMax),
    max: sidebarMax,
    state: sidebarState,
    onChange: (next) =>
      narrow
        ? setDrawer((value) => ({ ...value, sidebar: !next.collapsed }))
        : setSettings((value) => ({
            ...value,
            sidebar: keepSavedWidth(value.sidebar, next, sidebarWidth),
          })),
  });
  const peekable = !narrow && sidebarState.collapsed;
  const peekOpen = peekable && peek !== null && !sidebar.dragging;
  const { toggle } = sidebar;
  const toggleSidebar = useCallback(() => {
    if (!peekOnly) toggle();
    else if (peekOpen) dismissPeek();
    else holdPeek();
  }, [peekOnly, peekOpen, toggle, dismissPeek, holdPeek]);

  const inspector = usePanel({
    side: "right",
    defaultWidth: INSPECTOR.defaultWidth,
    min: Math.min(INSPECTOR.min, inspectorMax),
    max: inspectorMax,
    state: inspectorState,
    onChange: (next) =>
      narrow
        ? setDrawer((value) => ({ ...value, inspector: !next.collapsed }))
        : setSettings((value) => ({
            ...value,
            inspector: keepSavedWidth(value.inspector, next, inspectorWidth),
          })),
  });

  const entry = useTransactionEntryController({
    saver: transactionSaver,
    // On a narrow screen the drawers cover the register.
    reveal: () => {
      if (narrow) setDrawer({ sidebar: false, inspector: false });
    },
  });

  const closeSettings = useCallback(
    () => window.history.pushState(null, "", returnHref),
    [returnHref],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTyping(event.target) || event.metaKey || event.ctrlKey) return;
      // A popover handles its own keys; Escape there closes it and nothing else.
      if (
        event.target instanceof Element &&
        event.target.closest(
          '[role="dialog"], [role="alertdialog"], [role="menu"]',
        )
      )
        return;
      if (settingsOpen) {
        if (event.key === "[") toggleSidebar();
        else if (event.key === "Escape") closeSettings();
        else return;
        event.preventDefault();
        return;
      }
      if (event.key === "[") toggleSidebar();
      else if (event.key === "]" && screen.type !== "register")
        inspector.toggle();
      else if (event.key === "n" && screen.type === "plan")
        setAddingGroup(true);
      else if (event.key === "n" && recordable) {
        if (!entry.start({ accountId: screen.accountId })) return;
      } else if (event.key === "Escape") {
        if (peekOpen) dismissPeek();
        else if (narrow && (drawer.sidebar || drawer.inspector)) {
          setDrawer({ sidebar: false, inspector: false });
        } else if (screen.type === "loans" && screen.loanId) {
          window.history.pushState(
            null,
            "",
            screenHref(
              { type: "loans", loanId: null },
              new URLSearchParams(window.location.search),
            ),
          );
        } else if (checked.length) {
          setChecked([]);
          setSelectedId(null);
        } else if (screen.type === "reflect" && (path.group ?? path.categoryId))
          // Escape climbs one level of the report, like its breadcrumbs.
          setPath(path.categoryId && path.group ? { group: path.group } : {});
        else setSelectedId(null);
      } else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    toggleSidebar,
    dismissPeek,
    inspector,
    narrow,
    drawer,
    peekOpen,
    checked.length,
    screen,
    recordable,
    path,
    entry,
    settingsOpen,
    closeSettings,
  ]);

  const navigateTo = (href: string) => {
    if (entry.holdForDraft()) return false;
    setCameFrom(null);
    if (`${window.location.pathname}${window.location.search}` !== href)
      window.history.pushState(null, "", href);
    const next = screenAt(href.split("?")[0]!);
    if (narrow)
      setDrawer({
        sidebar: false,
        inspector: next?.type === "loans" && Boolean(next.loanId),
      });
    dismissPeek();
    return true;
  };

  const hrefFor = (next: Screen) => {
    const query = new URLSearchParams(budgetAddress.searchParams);
    query.set("month", addressMonth);
    return screenHref(next, query);
  };
  const navigate = (next: Screen, id?: string, month?: string) => {
    const address = new URL(hrefFor(next), window.location.origin);
    if (id) address.searchParams.set("transaction", id);
    if (month) address.searchParams.set("month", month);
    return navigateTo(`${address.pathname}${address.search}`);
  };

  const setRegisterFilter = (
    key: "view" | "q",
    value: string,
    replace = false,
  ) => {
    const address = new URL(window.location.href);
    if (value) address.searchParams.set(key, value);
    else address.searchParams.delete(key);
    address.searchParams.delete("transaction");
    const href = `${address.pathname}${address.search}`;
    if (replace) window.history.replaceState(null, "", href);
    else window.history.pushState(null, "", href);
  };

  // Opens a transaction in its own account's register, selected, for the
  // month it happened. Opened from a plan category's activity, the register
  // offers the way back to it.
  const jump = (
    transaction: { id: string; accountId: string; date: string },
    from?: Category,
  ) => {
    const plan = `${window.location.pathname}${window.location.search}`;
    const opened = navigate(
      { type: "register", accountId: transaction.accountId },
      transaction.id,
      transaction.date.slice(0, 7),
    );
    if (opened && from)
      setCameFrom({
        href: plan,
        accountId: transaction.accountId,
        categoryId: from.id,
        name: from.name,
      });
  };
  const returnTo = useRef<string | null>(null);
  // Only in the register the transaction opened in; browsing anywhere else
  // forgets it.
  const back: Way | null =
    cameFrom &&
    screen.type === "register" &&
    screen.accountId === cameFrom.accountId
      ? {
          name: cameFrom.name,
          label: `Back to ${cameFrom.name} in the plan`,
          onGo: () => {
            if (!navigateTo(cameFrom.href)) return;
            setRevealed({ type: "category", id: cameFrom.categoryId });
            returnTo.current = cameFrom.categoryId;
          },
        }
      : null;
  // Back in the plan, the category is selected with its details open, as if
  // its row was clicked. This runs after the address change has cleared the
  // register's selection.
  useEffect(() => {
    const id = returnTo.current;
    if (!id || screen.type !== "plan") return;
    returnTo.current = null;
    if (inspectorState.collapsed) inspector.toggle();
    setSelectedId(id);
    setChecked([id]);
  }, [screen, inspectorState.collapsed, inspector]);

  // Like YNAB, clicking a row selects just that row: its checkbox ticks and
  // any others clear. Clicking a selected row deselects it. Checkboxes add
  // to or remove from the selection.
  const selectOnly = (id: string) => {
    if (checked.includes(id)) {
      setChecked(checked.filter((item) => item !== id));
      setSelectedId(null);
    } else {
      setSelectedId(id);
      setChecked([id]);
    }
  };

  // What was just added shows in every category, so no view hides it. A new
  // category is selected with its details open, as if its row was clicked.
  const addCategory: AddCategory = {
    ...categoryAdder,
    reveal: (added) => {
      setSettings((value) => ({ ...value, planView: null }));
      if (added.type === "category") {
        if (inspectorState.collapsed) inspector.toggle();
        setSelectedId(added.id);
        setChecked([added.id]);
      }
      setRevealed(added);
    },
  };

  // Run from settings, so they stay open over the restored shell.
  const reset = () => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Reset this tab even when the saved settings are inaccessible.
    }
    switchColors(defaults);
    setSelectedId(null);
    setChecked([]);
    setReportKind("breakdown");
    setFilters(defaultFilters);
    setPath({});
    setGrouping("categories");
    setDrawer({ sidebar: false, inspector: false });
  };

  // Flip colors in one frame instead of letting each control run its own
  // color transition.
  const switchColors = (change: Partial<Settings>) => {
    if (rootElement) rootElement.dataset.switching = "";
    setSettings((value) => ({ ...value, ...change }));
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (rootElement) delete rootElement.dataset.switching;
      }),
    );
  };
  const palette =
    settings.theme === "dark" ? findPalette(settings.palette) : null;

  // The sidebar's contents, pinned or peeking.
  const navigation = (toggleLabel: string, onToggle: () => void) =>
    settingsPage ? (
      <SettingsNav
        toggleLabel={toggleLabel}
        onToggle={onToggle}
        page={settingsPage}
        returnHref={returnHref}
        hrefFor={(page) => settingsHref(page, returnHref)}
        onNavigate={navigateTo}
      />
    ) : (
      <Sidebar
        sectionOrder={settings.sidebarSectionOrder}
        onReorderSections={(sidebarSectionOrder) =>
          setSettings((value) => ({ ...value, sidebarSectionOrder }))
        }
        screen={screen}
        hrefFor={hrefFor}
        onNavigate={navigateTo}
        toggleLabel={toggleLabel}
        onToggle={onToggle}
        settingsHref={(page) => {
          const address = new URL(budgetHref, window.location.origin);
          address.searchParams.set("month", addressMonth);
          return settingsHref(page, `${address.pathname}${address.search}`);
        }}
      />
    );

  // An account's register is the whole screen: its balances, actions, and
  // review notice replace the details panel.
  const register = screen.type === "register";

  return (
    <ShellDataProvider value={data}>
      <ActionProviders
        accountStatus={accountStatusContext}
        moveMoney={moveMoney}
        addCategory={addCategory}
        transactionEntry={entry}
        targetEditing={targetEditing}
      >
        <div
          ref={setRootElement}
          className={styles.root}
          data-theme={settings.theme}
          data-palette={palette?.name}
          style={palette ? paletteVars(palette) : undefined}
          data-ready={ready || undefined}
          data-narrow={narrow || undefined}
          data-dragging={sidebar.dragging || inspector.dragging || undefined}
          data-peekable={peekable || undefined}
        >
          <SurfaceProvider container={rootElement}>
            <a className={styles.skipLink} href="#app-content">
              Skip to content
            </a>

            <aside
              id="app-sidebar"
              className={styles.sidebar}
              style={{ width: sidebar.width }}
              data-open={sidebar.width > 0 || undefined}
              aria-hidden={sidebar.width === 0 || undefined}
              inert={sidebar.width === 0}
            >
              <div
                className={styles.sidebarInner}
                style={{ width: sidebar.contentWidth }}
              >
                {navigation("Hide sidebar", sidebar.toggle)}
              </div>
            </aside>

            {peekable && (
              <>
                <div
                  className={styles.peekScrim}
                  data-open={peekOpen || undefined}
                  aria-hidden
                  onClick={() => dismissPeek()}
                />
                <div
                  className={styles.peek}
                  data-open={peekOpen || undefined}
                  style={{ width: sidebarWidth }}
                  aria-hidden={!peekOpen || undefined}
                  inert={!peekOpen}
                  onPointerEnter={openPeek}
                  onPointerLeave={closePeek}
                >
                  {/* The peek floats a collapsed sidebar; its toggle pins
                      it open, or closes it where the sidebar can't be
                      pinned. */}
                  {peekOnly
                    ? navigation("Hide sidebar", dismissPeek)
                    : navigation("Show sidebar", () => {
                        dismissPeek();
                        sidebar.toggle();
                      })}
                </div>
              </>
            )}

            {narrow && (drawer.sidebar || (!register && drawer.inspector)) && (
              <div
                className={styles.scrim}
                data-scrim
                aria-hidden
                onClick={() => setDrawer({ sidebar: false, inspector: false })}
              />
            )}

            <div className={styles.main}>
              <div
                {...(peekOnly ? { "aria-hidden": true } : sidebar.handleProps)}
                className={styles.handle}
                data-side="left"
                aria-label="Resize sidebar"
                aria-controls="app-sidebar"
                data-active={sidebar.dragging || undefined}
                onPointerEnter={peekable ? openPeek : undefined}
                onPointerLeave={peekable ? closePeek : undefined}
              />
              <div className={styles.panel}>
                <header className={styles.header}>
                  <div
                    className={styles.toggleSlot}
                    data-show={sidebarState.collapsed || undefined}
                    onPointerEnter={peekable ? openPeek : undefined}
                    onPointerLeave={peekable ? closePeek : undefined}
                  >
                    <div>
                      <IconButton
                        label="Show sidebar"
                        shortcut="["
                        onClick={
                          peekOnly
                            ? holdPeek
                            : () => {
                                dismissPeek();
                                sidebar.toggle();
                              }
                        }
                      >
                        <PanelLeftIcon aria-hidden />
                      </IconButton>
                    </div>
                  </div>
                  {settingsOpen ? (
                    <SettingsHeading page={settingsPage} />
                  ) : (
                    <HeaderTitle screen={screen} accountName={account?.name} />
                  )}
                  {settingsOpen ? null : screen.type === "reflect" ? (
                    <ReportTabs value={reportKind} onChange={setReportKind} />
                  ) : everyMonth ? null : (
                    <MonthNav month={data.month} onChange={onMonthChange} />
                  )}
                </header>

                {settingsOpen ? (
                  <div className={styles.body}>
                    <main
                      id="app-content"
                      className={styles.content}
                      tabIndex={-1}
                    >
                      {settingsPage === "people" ? (
                        <PeopleSettings />
                      ) : settingsPage === "profile" ? (
                        <ProfileSettings
                          onRename={renameBudget}
                          onUpdate={updatePreferences}
                        />
                      ) : (
                        <AppearanceSettings
                          settings={settings}
                          onChange={switchColors}
                          onReset={reset}
                        />
                      )}
                    </main>
                  </div>
                ) : (
                  <>
                    {screen.type === "register" &&
                      (account?.inactive ? (
                        <InactiveAccountSummary
                          key={account.id}
                          account={account}
                        />
                      ) : (
                        <AccountSummary
                          key={account?.id ?? "all"}
                          accounts={account ? [account] : activeAccounts}
                          account={account}
                          ledgerMonth={ledgerFilters.month}
                          reconciling={reconciling}
                        />
                      ))}

                    <div
                      className={styles.toolbar}
                      data-wrap={register || undefined}
                    >
                      {screen.type === "plan" && (
                        <PlanViews
                          value={settings.planView}
                          onChange={(planView) =>
                            setSettings((value) => ({ ...value, planView }))
                          }
                        />
                      )}
                      {screen.type === "reflect" && (
                        <ReflectFilters
                          filters={filters}
                          onChange={(next) => {
                            setFilters(next);
                            setPath({});
                          }}
                        />
                      )}
                      {partnerLedger && (
                        <PersonFilters
                          account={account}
                          value={ledgerFilters}
                          onChange={(next) => {
                            setNarrowed({
                              accountId: account.id,
                              filters: next,
                            });
                            if (
                              next.month !== ledgerFilters.month ||
                              next.side !== ledgerFilters.side
                            ) {
                              setSelectedId(null);
                              setChecked([]);
                            }
                          }}
                        />
                      )}
                      {recordable && (
                        <Button
                          size="sm"
                          aria-pressed={reviewOnly}
                          onClick={() => {
                            setRegisterFilter(
                              "view",
                              reviewOnly ? "" : "review",
                            );
                            setSelectedId(null);
                            setChecked([]);
                          }}
                        >
                          <span className={styles.reviewDot} data-on />
                          To review
                          <span className={styles.numeric}>
                            {data.reviewCount(account?.id)}
                          </span>
                        </Button>
                      )}
                      {recordable && (
                        <AddTransactionTooltip editing={Boolean(entry.session)}>
                          <Button
                            size="sm"
                            aria-label={phone ? "Add transaction" : undefined}
                            data-transaction-opener="new"
                            disabled={
                              Boolean(entry.session) || !activeAccounts.length
                            }
                            onClick={() =>
                              entry.start({ accountId: screen.accountId })
                            }
                          >
                            <PlusIcon aria-hidden />
                            {phone ? "Add" : "Add transaction"}
                          </Button>
                        </AddTransactionTooltip>
                      )}
                      <div
                        className={styles.toolbarActions}
                        data-partner={partnerLedger ? true : undefined}
                      >
                        {screen.type === "register" && (
                          <SearchField
                            value={query}
                            onChange={(next) => {
                              setQuery(next);
                              setRegisterFilter("q", next, true);
                              setSelectedId(null);
                              setChecked([]);
                            }}
                            placeholder={
                              phone && partnerLedger
                                ? "Search"
                                : `Search ${account?.name ?? "all accounts"}`
                            }
                          />
                        )}
                        {!register && (
                          <IconButton
                            label={
                              inspectorState.collapsed
                                ? "Show details"
                                : "Hide details"
                            }
                            shortcut="]"
                            variant="secondary"
                            pressed={!inspectorState.collapsed}
                            onClick={inspector.toggle}
                          >
                            <PanelRightIcon aria-hidden />
                          </IconButton>
                        )}
                      </div>
                    </div>

                    <div className={styles.body}>
                      <main
                        id="app-content"
                        className={styles.content}
                        tabIndex={-1}
                      >
                        {screen.type === "plan" && (
                          <PlanView
                            view={settings.planView}
                            // Opens the details panel, then selects just that row,
                            // like the register.
                            onSelect={(id) => {
                              if (inspectorState.collapsed) inspector.toggle();
                              selectOnly(id);
                            }}
                            checked={checked}
                            onCheck={check}
                            reveal={revealed}
                            onJump={jump}
                            addingGroup={addingGroup}
                            onAddingGroupChange={setAddingGroup}
                          />
                        )}
                        {screen.type === "register" && (
                          <>
                            {account?.kind === "person" ? (
                              <PersonRegister
                                key={account.id}
                                account={account}
                                query={deferredQuery}
                                filters={ledgerFilters}
                                onJump={jump}
                                selectedId={selectedId}
                                onSelect={selectOnly}
                                checked={checked}
                                onCheck={check}
                              />
                            ) : (
                              <RegisterView
                                key={screen.accountId ?? "all"}
                                accountId={screen.accountId}
                                reviewOnly={reviewOnly}
                                query={deferredQuery}
                                selectedId={selectedId}
                                revealId={routeSelection}
                                onSelect={selectOnly}
                                checked={checked}
                                onCheck={check}
                                onJump={jump}
                                back={back}
                              />
                            )}
                          </>
                        )}
                        {screen.type === "loans" && (
                          <LoansView
                            selectedId={selectedId}
                            onSelect={(id) =>
                              navigate({ type: "loans", loanId: id })
                            }
                          />
                        )}
                        {screen.type === "reflect" && (
                          <ReflectView
                            spending={spending}
                            highlight={highlight}
                            grouping={grouping}
                            onGroupingChange={(next) => {
                              setGrouping(next);
                              setPath({});
                            }}
                            showList={inspectorState.collapsed}
                            kind={reportKind}
                            filters={filters}
                            path={path}
                            onPath={setPath}
                            onFiltersChange={setFilters}
                            onOpenTransaction={(entry) => {
                              // Like YNAB: the transaction, selected, in its own
                              // account's register for the month it happened.
                              navigate(
                                {
                                  type: "register",
                                  accountId: entry.accountId ?? null,
                                },
                                entry.transactionId,
                                entry.date.slice(0, 7),
                              );
                            }}
                          />
                        )}
                      </main>

                      {!register && (
                        <div className={styles.inspectorSlot}>
                          <div
                            {...inspector.handleProps}
                            className={styles.handle}
                            data-side="right"
                            aria-label="Resize details panel"
                            data-active={inspector.dragging || undefined}
                          />
                          <aside
                            className={styles.inspector}
                            style={{ width: inspector.width }}
                            aria-label="Details"
                            aria-hidden={inspector.width === 0 || undefined}
                            inert={inspector.width === 0}
                          >
                            <div
                              className={styles.inspectorInner}
                              style={{ width: inspector.contentWidth }}
                            >
                              {screen.type === "reflect" ? (
                                spending.report ? (
                                  <Card>
                                    <SpendingList
                                      report={spending.report}
                                      path={path}
                                      highlight={highlight}
                                    />
                                  </Card>
                                ) : (
                                  !spending.error && (
                                    // Announced by the report's own status.
                                    <div aria-hidden inert>
                                      <Card>
                                        <SpendingListSkeleton
                                          level={levelOf(path, grouping)}
                                        />
                                      </Card>
                                    </div>
                                  )
                                )
                              ) : (
                                <Inspector
                                  screen={screen}
                                  selectedId={selectedId}
                                  checked={checked}
                                  view={settings.planView}
                                  onJump={jump}
                                />
                              )}
                            </div>
                          </aside>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>

            <AccountStatusDialog
              request={statusRequest}
              onClose={() => setStatusRequest(null)}
              onNavigate={navigateTo}
            />
            {overlays}
          </SurfaceProvider>
        </div>
      </ActionProviders>
    </ShellDataProvider>
  );
}

// While the editor is open Add is disabled, and its tooltip, left open
// under the pointer that clicked it, would take the editor's Escape.
function AddTransactionTooltip({
  editing,
  children,
}: {
  editing: boolean;
  children: ReactNode;
}) {
  if (editing) return children;
  return (
    <Tooltip label="Add a transaction" shortcut="N">
      {children}
    </Tooltip>
  );
}

// What the shell needs to add a category; it shows the category itself.
export type CategoryAdder = Omit<AddCategory, "reveal">;

function ActionProviders({
  accountStatus,
  moveMoney,
  addCategory,
  transactionEntry,
  targetEditing,
  children,
}: {
  accountStatus: AccountStatusContext;
  moveMoney: MoveMoney;
  addCategory: AddCategory;
  transactionEntry: TransactionEntry;
  targetEditing: TargetEditing;
  children: ReactNode;
}) {
  return (
    <AccountStatusProvider value={accountStatus}>
      <MoveMoneyProvider value={moveMoney}>
        <AddCategoryProvider value={addCategory}>
          <TransactionEntryProvider value={transactionEntry}>
            <TargetEditingProvider value={targetEditing}>
              {children}
            </TargetEditingProvider>
          </TransactionEntryProvider>
        </AddCategoryProvider>
      </MoveMoneyProvider>
    </AccountStatusProvider>
  );
}

function HeaderTitle({
  screen,
  accountName,
}: {
  screen: Screen;
  accountName?: string;
}) {
  if (screen.type === "plan") return <h1 className="sr-only">Plan</h1>;

  return (
    <div className={styles.titleGroup}>
      <h1 className={styles.headerTitle}>
        {screen.type === "reflect"
          ? "Reflect"
          : screen.type === "loans"
            ? "Loans"
            : (accountName ?? "All accounts")}
      </h1>
    </div>
  );
}

// YNAB's report switcher. Both reports share the filters and drill level.
export function ReportTabs({
  value,
  onChange,
}: {
  value: ReportKind;
  onChange: (kind: ReportKind) => void;
}) {
  const tabs: [ReportKind, string][] = [
    ["breakdown", "Spending Breakdown"],
    ["trends", "Spending Trends"],
  ];
  return (
    <div className={styles.reportTabs} role="tablist" aria-label="Report">
      {tabs.map(([kind, label]) => (
        <button
          type="button"
          role="tab"
          key={kind}
          id={`report-tab-${kind}`}
          aria-selected={value === kind}
          aria-controls="app-content"
          tabIndex={value === kind ? 0 : -1}
          className={styles.reportTab}
          onClick={() => onChange(kind)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
            const [next] = tabs.find(([id]) => id !== kind)!;
            onChange(next);
            document.getElementById(`report-tab-${next}`)?.focus();
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
