"use client";

import {
  ArrowLeftRightIcon,
  ChartNoAxesCombinedIcon,
  ChartPieIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PlusIcon,
  WalletCardsIcon,
  ZapIcon,
} from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useSyncExternalStore, type ReactNode } from "react";
import { currentMonth, monthName } from "~/components/budget/format";
import { useMediaQuery } from "~/components/shared/use-media-query";
import { IconButton } from "~/components/ui/icon-button";
import { Register } from "~/components/ui/register";
import grid from "~/components/ui/register.module.css";
import {
  SettingRow,
  SettingsPage,
  SettingsSection,
} from "~/components/ui/settings";
import { Skeleton } from "~/components/ui/skeleton";
import { SurfaceProvider } from "~/components/ui/surface";
import {
  screenAt,
  settingsHref,
  settingsPageAt,
  settingsReturnHref,
  SHELL_PATH,
  type Screen,
} from "~/components/workspace/routes";
import { ReportTabs, settingsTitles } from "./app-shell";
import { Card } from "~/components/ui/card";
import { Property, SkeletonSection } from "./cards";
import { autoAssignOptions } from "./inspector";
import { MonthLabel } from "./month-picker";
import { findPalette, paletteVars } from "./palettes";
import { ReflectSkeleton } from "./reflect/reflect-view";
import { SpendingListSkeleton } from "./reflect/spending-list";
import { defaults, type Settings } from "./settings";
import { Caret, SettingsNav } from "./sidebar";
import { registerColumns, registerLayout } from "./views";
import styles from "./shell.module.css";
import skeleton from "./shell-skeleton.module.css";

// Placeholder rows, sized like a small real budget. Widths vary so the
// columns read as text rather than stripes.
const accounts = {
  Cash: [92, 64],
  Credit: [76],
};
const groups = [
  { name: 132, categories: [96] },
  { name: 52, categories: [48, 64, 88] },
  { name: 84, categories: [70, 44, 102, 58] },
];
// Payee and category widths, and whether the row is money out or in.
const transactions = [
  [104, 72, "out"],
  [76, 96, "out"],
  [128, 64, "in"],
  [88, 80, "out"],
  [112, 104, "out"],
  [64, 72, "out"],
  [96, 88, "in"],
  [120, 60, "out"],
] as const;
const loans = [112, 84, 136];
const settingRows = [96, 132, 112];

const subscribeNever = () => () => undefined;
const ignore = () => undefined;

// The app shell while the budget loads: the real frame, in the layout and
// theme saved on this device, with bones wherever the budget's data goes.
// Anything that reads the same for every budget (navigation, the screen
// title, the month, column headers) shows as itself, so only the data
// changes when it arrives. A reload keeps its address, so the frame is the
// screen the address names.
export function ShellSkeleton({
  settings,
  month,
}: {
  settings: Settings;
  // The month being opened, like "October 2026".
  month: string;
}) {
  const search = useSearchParams();
  return (
    <ShellBones
      settings={settings}
      month={month}
      search={new URLSearchParams(search?.toString())}
    />
  );
}

const noSearch = new URLSearchParams();

// The skeleton as the page's static document holds it, for the moment
// before the app's code runs. The document is the same for every person
// and every query, so it can't know this device's layout, the month, or
// what follows the "?"; the skeleton above takes over with all three.
export function ShellFallback() {
  return (
    <ShellBones
      settings={defaults}
      month={monthName(currentMonth())}
      search={noSearch}
    />
  );
}

function ShellBones({
  settings,
  month,
  search,
}: {
  settings: Settings;
  month: string;
  search: URLSearchParams;
}) {
  const { sidebar, inspector } = settings;
  const pathname = usePathname() ?? SHELL_PATH;
  const settingsPage = settingsPageAt(pathname);
  const screen: Screen = screenAt(pathname) ?? { type: "plan" };
  // The month comes from the clock, and the server's render may be days old:
  // the page is prerendered at build. It shows from the first client render.
  const hydrated = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
  // Narrow screens open the details as a drawer, closed at first.
  const narrow = useMediaQuery("(max-width: 860px)");
  const palette =
    settings.theme === "dark" ? findPalette(settings.palette) : null;
  const inspectorOpen = !narrow && !inspector.collapsed;
  const monthNav = (
    <div className={styles.monthNav}>
      <IconButton label="Previous month">
        <ChevronLeftIcon aria-hidden />
      </IconButton>
      <span className={`${styles.monthButton} ${skeleton.month}`}>
        <MonthLabel year={month.slice(-4)}>
          {hydrated ? month : <Skeleton width={88} />}
        </MonthLabel>
      </span>
      <IconButton label="Next month">
        <ChevronRightIcon aria-hidden />
      </IconButton>
    </div>
  );
  const detailsToggle = (
    <IconButton
      label="Show details"
      variant="secondary"
      pressed={inspectorOpen}
    >
      <PanelRightIcon aria-hidden />
    </IconButton>
  );

  let title: ReactNode = null;
  let headerEnd: ReactNode = null;
  let body: ReactNode;
  if (settingsPage) {
    title = (
      <div className={styles.titleGroup}>
        <span className={styles.crumb}>Settings</span>
        <ChevronRightIcon
          size={12}
          className={styles.crumbSeparator}
          aria-hidden
        />
        <h1 className={styles.headerTitle}>{settingsTitles[settingsPage]}</h1>
      </div>
    );
    body = (
      <div className={styles.body}>
        <div className={styles.content}>
          <SettingsPage>
            <SettingsSection aria-label={settingsTitles[settingsPage]}>
              {settingRows.map((width) => (
                <SettingRow
                  key={width}
                  label={<Skeleton width={width} />}
                  description={<Skeleton width={width + 96} />}
                >
                  <Skeleton shape="button-sm" width={112} />
                </SettingRow>
              ))}
            </SettingsSection>
          </SettingsPage>
        </div>
      </div>
    );
  } else if (screen.type === "register") {
    title = (
      <div className={styles.titleGroup}>
        <h1 className={styles.headerTitle}>
          {screen.accountId ? <Skeleton width={120} /> : "All accounts"}
        </h1>
      </div>
    );
    body = <RegisterBones accountColumn={screen.accountId === null} />;
  } else if (screen.type === "reflect") {
    title = (
      <div className={styles.titleGroup}>
        <h1 className={styles.headerTitle}>Reflect</h1>
      </div>
    );
    headerEnd = <ReportTabs value="breakdown" onChange={ignore} />;
    body = (
      <Panel
        toolbar={
          <>
            <div className={styles.views}>
              {[184, 104, 92].map((width) => (
                <Skeleton key={width} shape="button-sm" width={width} />
              ))}
            </div>
            <div className={styles.toolbarActions}>{detailsToggle}</div>
          </>
        }
        content={<ReflectSkeleton showList={!inspectorOpen} />}
        inspector={
          <Card>
            <SpendingListSkeleton level="categories" />
          </Card>
        }
        width={inspector}
      />
    );
  } else if (screen.type === "loans") {
    title = (
      <div className={styles.titleGroup}>
        <h1 className={styles.headerTitle}>Loans</h1>
      </div>
    );
    headerEnd = monthNav;
    body = (
      <Panel
        toolbar={<div className={styles.toolbarActions}>{detailsToggle}</div>}
        content={
          <div className={styles.list}>
            <div className={`${styles.loanColumns} ${styles.columnHeader}`}>
              <span>Loan</span>
              <span data-optional>Rate</span>
              <span data-optional>Payoff</span>
              <span className={styles.numeric}>Balance</span>
            </div>
            {loans.map((width) => (
              <div
                key={width}
                className={`${styles.loanColumns} ${styles.row}`}
              >
                <Skeleton width={width} />
                <span data-optional>
                  <Skeleton width={44} />
                </span>
                <span data-optional>
                  <Skeleton width={72} />
                </span>
                <span className={styles.numeric}>
                  <Skeleton width={72} />
                </span>
              </div>
            ))}
          </div>
        }
        inspector={
          screen.loanId ? (
            <>
              <SkeletonSection title="">
                <Property label="Remaining balance">
                  <Skeleton width={72} />
                </Property>
              </SkeletonSection>
              <Card>
                {["Rate", "Payment", "Funded", "Payoff"].map((label) => (
                  <Property key={label} label={label}>
                    <Skeleton width={72} />
                  </Property>
                ))}
              </Card>
            </>
          ) : (
            <>
              <SkeletonSection title="Loans">
                <Property label="Total remaining">
                  <Skeleton width={72} />
                </Property>
              </SkeletonSection>
              <Card>
                {["Monthly", "Funded"].map((label) => (
                  <Property key={label} label={label}>
                    <Skeleton width={72} />
                  </Property>
                ))}
              </Card>
            </>
          )
        }
        width={inspector}
      />
    );
  } else {
    headerEnd = monthNav;
    body = (
      <Panel
        toolbar={
          <>
            <div className={styles.views}>
              {[36, 96, 84, 112, 104, 136].map((width, index) => (
                <Skeleton key={index} shape="button-sm" width={width} />
              ))}
            </div>
            <div className={styles.toolbarActions}>{detailsToggle}</div>
          </>
        }
        content={
          <div className={styles.list}>
            <div className={`${styles.columns} ${styles.columnHeader}`}>
              <span>Category</span>
              <span className={styles.numeric} data-optional>
                Assigned
              </span>
              <span className={styles.numeric} data-optional>
                Activity
              </span>
              <span className={styles.numeric}>Available</span>
            </div>
            {groups.map((group, index) => (
              <div key={index}>
                <div className={`${styles.columns} ${styles.groupRow}`}>
                  <Skeleton width={group.name} />
                  <Figures />
                </div>
                {group.categories.map((width, index) => (
                  <div
                    key={index}
                    className={`${styles.columns} ${styles.row}`}
                  >
                    <span className={skeleton.category}>
                      <Skeleton width={width} />
                      <Skeleton shape="funding-bar" />
                    </span>
                    <Figures pill />
                  </div>
                ))}
              </div>
            ))}
          </div>
        }
        inspector={
          <>
            <SkeletonSection title="Ready to Assign">
              <div className={styles.rtaCard}>
                <Skeleton shape="figure" width={112} />
                <div className={styles.rtaAction}>
                  <Skeleton shape="button" />
                </div>
              </div>
            </SkeletonSection>
            {/* The summary's title holds its height until the month is
                known. */}
            <SkeletonSection
              title={hydrated ? `${month.split(" ")[0]}'s summary` : ""}
            >
              {["Last month", "Assigned", "Activity", "Available"].map(
                (label) => (
                  <Property key={label} label={label}>
                    <Skeleton width={72} />
                  </Property>
                ),
              )}
              <div className={styles.cardSection}>
                <h3 className={styles.cardSectionTitle}>Cost to Be Me</h3>
                {["Targets", "Income"].map((label) => (
                  <Property key={label} label={label}>
                    <Skeleton width={72} />
                  </Property>
                ))}
              </div>
            </SkeletonSection>
            {/* Auto-Assign's options every budget has; only their amounts
                are data. */}
            <SkeletonSection title="Auto-Assign">
              <ul className={styles.actionList}>
                {autoAssignOptions.map(([option, label]) => (
                  <li key={option}>
                    <span className={styles.actionItem}>
                      <ZapIcon size={13} aria-hidden />
                      <span>{label}</span>
                      <span className={styles.numeric}>
                        <Skeleton width={52} />
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </SkeletonSection>
          </>
        }
        width={inspector}
      />
    );
  }

  return (
    <div
      className={`${styles.root} ${skeleton.root}`}
      data-theme={settings.theme}
      data-palette={palette?.name}
      style={palette ? paletteVars(palette) : undefined}
      aria-busy
    >
      <SurfaceProvider container={null}>
        <p className="sr-only" role="status">
          Opening your budget…
        </p>

        <aside
          className={`${styles.sidebar} ${skeleton.sidebar}`}
          style={{ width: sidebar.collapsed ? 0 : sidebar.width }}
          aria-hidden
          inert
        >
          <div className={styles.sidebarInner} style={{ width: sidebar.width }}>
            {settingsPage ? (
              <SettingsNav
                toggleLabel="Hide sidebar"
                onToggle={ignore}
                page={settingsPage}
                returnHref={settingsReturnHref(search)}
                hrefFor={(page) => settingsHref(page, SHELL_PATH)}
                onNavigate={ignore}
              />
            ) : (
              <BudgetNav screen={screen} />
            )}
          </div>
        </aside>

        <div className={styles.main} aria-hidden inert>
          <div className={styles.panel}>
            <header className={styles.header}>
              <div
                className={`${styles.toggleSlot} ${skeleton.toggleSlot}`}
                data-show={sidebar.collapsed || undefined}
              >
                <div>
                  <IconButton label="Show sidebar">
                    <PanelLeftIcon aria-hidden />
                  </IconButton>
                </div>
              </div>
              {title}
              {headerEnd}
            </header>
            {body}
          </div>
        </div>
      </SurfaceProvider>
    </div>
  );
}

// The budget's navigation, with its accounts as bones.
function BudgetNav({ screen }: { screen: Screen }) {
  return (
    <div className={styles.sidebarNav}>
      <div className={styles.sidebarHeader}>
        <span className={styles.switcher}>
          <Skeleton shape="avatar" />
          <Skeleton width={112} />
        </span>
        <IconButton label="Hide sidebar">
          <PanelLeftIcon aria-hidden />
        </IconButton>
      </div>
      <div className={styles.sidebarScroll}>
        <ul className={styles.navList}>
          <NavItem
            icon={WalletCardsIcon}
            label="Plan"
            current={screen.type === "plan"}
          />
          <NavItem
            icon={ChartPieIcon}
            label="Reflect"
            current={screen.type === "reflect"}
          />
          <NavItem
            icon={ArrowLeftRightIcon}
            label="All accounts"
            current={screen.type === "register" && screen.accountId === null}
          />
          <NavItem
            icon={ChartNoAxesCombinedIcon}
            label="Loans"
            current={screen.type === "loans"}
          />
        </ul>
        {Object.entries(accounts).map(([label, widths]) => (
          <section key={label} className={styles.navSection}>
            <span className={styles.sectionHeading}>
              <span>{label}</span>
              <Caret />
            </span>
            <div className={styles.sectionBody}>
              <div>
                <ul className={`${styles.navList} ${styles.nested}`}>
                  {widths.map((width, index) => (
                    <li key={index}>
                      <span className={styles.navItem}>
                        <span className={styles.navLabel}>
                          <Skeleton width={width} />
                        </span>
                        <Skeleton width={56} />
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </section>
        ))}
      </div>
      <div className={styles.sidebarFooter}>
        <IconButton label="Add account">
          <PlusIcon aria-hidden />
        </IconButton>
      </div>
    </div>
  );
}

// A screen's toolbar over its content and details panel.
function Panel({
  toolbar,
  content,
  inspector,
  width: { collapsed, width },
}: {
  toolbar: ReactNode;
  content: ReactNode;
  inspector: ReactNode;
  width: Settings["inspector"];
}) {
  return (
    <>
      <div className={styles.toolbar}>{toolbar}</div>
      <div className={styles.body}>
        <div className={styles.content}>{content}</div>
        <div className={`${styles.inspectorSlot} ${skeleton.inspector}`}>
          <aside
            className={styles.inspector}
            style={{ width: collapsed ? 0 : width }}
          >
            <div className={styles.inspectorInner} style={{ width }}>
              {inspector}
            </div>
          </aside>
        </div>
      </div>
    </>
  );
}

// A register's balances, toolbar, and column headers over placeholder rows.
// A register is the whole screen, with no details panel.
function RegisterBones({ accountColumn }: { accountColumn: boolean }) {
  return (
    <>
      <div className={styles.accountSummary}>
        <dl className={styles.balances}>
          <div>
            <dt>Cleared</dt>
            <dd>
              <Skeleton shape="figure" width={96} />
            </dd>
          </div>
          <span className={styles.balanceOperator}>+</span>
          <div>
            <dt>Uncleared</dt>
            <dd>
              <Skeleton shape="figure" width={72} />
            </dd>
          </div>
          <span className={styles.balanceOperator}>=</span>
          <div data-total>
            <dt>Working balance</dt>
            <dd>
              <Skeleton shape="figure" width={96} />
            </dd>
          </div>
        </dl>
      </div>
      <div className={styles.toolbar} data-wrap>
        <Skeleton shape="button-sm" width={96} />
        <Skeleton shape="button-sm" width={132} />
        <div className={styles.toolbarActions}>
          <Skeleton shape="button-sm" width={200} />
        </div>
      </div>
      <div className={styles.body}>
        <div className={styles.content}>
          <Register
            aria-label="Transactions"
            data-accounts={accountColumn || undefined}
            columns={registerColumns(accountColumn)}
            layout={registerLayout(accountColumn)}
            rows={transactions.map((_, index) => ({ id: String(index) }))}
            cells={({ id }) => {
              const [payee, category, flow] = transactions[Number(id)]!;
              return {
                label: "",
                content: (
                  <>
                    {accountColumn && (
                      <span data-column="account" data-optional>
                        <Skeleton width={84} />
                      </span>
                    )}
                    <span data-column="date" data-optional>
                      <Skeleton width={36} />
                    </span>
                    <span data-column="payee">
                      <Skeleton width={payee} />
                    </span>
                    <span data-column="category">
                      <Skeleton width={category} />
                    </span>
                    <span data-column="share" />
                    <span data-column="memo" data-roomy />
                    <span
                      className={grid.numeric}
                      data-column="outflow"
                      data-empty={flow === "out" ? undefined : true}
                    >
                      {flow === "out" && <Skeleton width={56} />}
                    </span>
                    <span
                      className={grid.numeric}
                      data-column="inflow"
                      data-empty={flow === "in" ? undefined : true}
                    >
                      {flow === "in" && <Skeleton width={56} />}
                    </span>
                    <span className={grid.statusCell} data-column="status" />
                  </>
                ),
              };
            }}
            selectedId={null}
            onSelect={ignore}
            checked={[]}
            onCheck={ignore}
            onOpen={ignore}
          />
        </div>
      </div>
    </>
  );
}

function NavItem({
  icon: Icon,
  label,
  current,
}: {
  icon: typeof WalletCardsIcon;
  label: string;
  current?: boolean;
}) {
  return (
    <li>
      <span
        className={styles.navItem}
        aria-current={current ? "page" : undefined}
      >
        <Icon size={14} className={styles.navIcon} aria-hidden />
        <span className={styles.navLabel}>{label}</span>
      </span>
    </li>
  );
}

// A plan row's Assigned, Activity, and Available columns.
function Figures({ pill }: { pill?: boolean }) {
  return (
    <>
      <span className={styles.numeric} data-optional>
        <Skeleton width={56} />
      </span>
      <span className={styles.numeric} data-optional>
        <Skeleton width={60} />
      </span>
      <span className={styles.numeric}>
        <Skeleton shape={pill ? "pill" : "text"} width={pill ? 68 : 56} />
      </span>
    </>
  );
}
