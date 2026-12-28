"use client";

import { useAuth, useUser } from "@clerk/nextjs";
import { useCallback, useEffect, useState } from "react";
import { LandmarkIcon, PlusIcon } from "lucide-react";
import {
  currentMonth,
  newId,
  today,
  formatMoney,
} from "~/components/budget/format";
import { readAmount } from "~/components/budget/amount";
import { AmountInput } from "~/components/ui/amount-input";
import { Button } from "~/components/ui/button";
import { Card } from "~/components/ui/card";
import { Field } from "~/components/ui/field";
import { Select } from "~/components/ui/select";
import { TextInput } from "~/components/ui/text-input";
import { api } from "~/trpc/react";
import type { Command } from "~/domain/engine";
import { directEntryAccounts } from "~/domain/register-entry";
import { directBankOptions } from "~/components/banks/bank-account-setup";
import { clearOnboarding, onboardingKeys } from "./storage";
import {
  BankConnectionsProvider,
  BankDialog,
  useBankConnections,
} from "~/components/app-shell/banks";
import { useBudgetSignOut } from "~/components/sync/use-budget-sign-out";
import { SHELL_PATH } from "~/components/workspace/routes";
import { PartnerSettings } from "~/components/settings/people";
import { ShellDataProvider } from "~/components/app-shell/shell-data";
import { toShellData } from "~/components/app-shell/model";
import {
  GuidedOnboarding,
  type BudgetBasics,
  setupSteps,
} from "~/components/entry/guided-onboarding";
import { EntryPage } from "~/components/entry/entry-page";
import {
  categoryDraftSchema,
  initialCategories,
} from "~/components/entry/onboarding-categories";
import { firstName } from "~/domain/invitation";
import batch from "~/components/entry/entry.module.css";
import styles from "~/components/entry/onboarding.module.css";

/**
 * The invitation link this tab's unfinished setup came from, kept beside
 * the setup draft so reopening the link carries on with the setup. A closed
 * tab loses it, and the link opens the invitation again.
 */
export function savedInvitation(userId: string) {
  return window.sessionStorage.getItem(onboardingKeys(userId).invitation);
}

// The invitation a newcomer signed, accepted in the step that creates their
// budget.
type OnboardingInvitation = { token: string; id: string; from: string };

export function Onboarding({
  invitation,
}: { invitation?: OnboardingInvitation } = {}) {
  const { userId } = useAuth();
  const { user } = useUser();
  const [signOutError, setSignOutError] = useState<string>();
  const signOut = useBudgetSignOut(setSignOutError);
  const [month, setMonth] = useState(currentMonth);
  const utils = api.useUtils();
  const state = api.budget.state.useQuery(
    { month },
    { enabled: Boolean(userId) },
  );
  const create = api.budget.onboard.useMutation();
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = () => utils.budget.state.invalidate();
  const run = async (command: Command) => {
    const current = await utils.client.budget.state.query({ month });
    await utils.client.budget.execute.mutate({
      command,
      baseRevision: current.revision,
      clientId: "onboarding",
    });
    await refresh();
  };
  const banks = useBankConnections({
    ...directBankOptions(utils, month, state.data),
    notify: setNotice,
  });
  const {
    stage: stageKey,
    invitation: invitationKey,
    categories: draftKey,
  } = onboardingKeys(userId);
  useEffect(() => {
    if (invitation && userId)
      window.sessionStorage.setItem(invitationKey, invitation.token);
  }, [invitation, userId, invitationKey]);
  const savedDraft = () => {
    // This is an unfinished setup draft; the saved budget remains on the server.
    try {
      return (
        categoryDraftSchema.safeParse(
          JSON.parse(window.sessionStorage.getItem(draftKey) ?? "null"),
        ).data ?? initialCategories
      );
    } catch {
      return initialCategories;
    }
  };
  const savedStage = () => {
    const value = window.sessionStorage.getItem(stageKey);
    return setupSteps.find(({ key }) => key !== "basics" && key === value)?.key;
  };
  if (state.isPending)
    return (
      <EntryPage>
        <main className={styles.main}>
          <p role="status">Opening your budget setup…</p>
        </main>
      </EntryPage>
    );
  if (state.error)
    return (
      <EntryPage>
        <main className={styles.main}>
          <p role="alert">{state.error.message}</p>
          <Button onClick={() => void state.refetch()}>Try again</Button>
        </main>
      </EntryPage>
    );
  if (state.data.status === "maintenance")
    return (
      <EntryPage>
        <main className={styles.main}>
          <p role="alert">
            Your budget is under maintenance. Try again in a few minutes.
          </p>
        </main>
      </EntryPage>
    );
  const view = state.data.view;
  const cashAccounts = directEntryAccounts(view?.accounts ?? []);
  const createBudget = async (input: BudgetBasics) => {
    const [firstName = "", ...rest] = input.yourName.split(/\s+/);
    if (user && input.yourName !== (user.fullName ?? ""))
      await user.update({ firstName, lastName: rest.join(" ") });
    const start = currentMonth(input.timezone);
    // Accepting joins the sender's household even if an earlier try made the budget.
    if (
      invitation ||
      !(await utils.client.budget.state.query({ month: start })).view
    )
      await create.mutateAsync({
        name: input.name,
        timezone: input.timezone,
        emailEnabled: input.emailEnabled,
        month: start,
        ...(invitation && { invitation: invitation.id }),
      });
    if (invitation) {
      window.sessionStorage.removeItem(invitationKey);
      // The link is spent; a reload carries on with the setup.
      window.history.replaceState(null, "", "/welcome");
    }
    window.sessionStorage.setItem(stageKey, "categories");
    setMonth(start);
    await refresh();
  };
  return (
    <BankConnectionsProvider value={banks}>
      <GuidedOnboarding
        email={user?.primaryEmailAddress?.emailAddress}
        initialName={user?.fullName ?? ""}
        onSignOut={signOut}
        signOutError={signOutError}
        initialDraft={savedDraft()}
        onDraftChange={(draft) =>
          window.sessionStorage.setItem(draftKey, JSON.stringify(draft))
        }
        initialStage={view ? (savedStage() ?? "categories") : "basics"}
        onStageChange={(stage) =>
          window.sessionStorage.setItem(stageKey, stage)
        }
        onCreate={createBudget}
        invitedBy={invitation && firstName(invitation.from)}
        onCategories={async (groups) => {
          const current = await utils.client.budget.state.query({ month });
          await utils.client.budget.setupCategories.mutate({
            operationId: newId(),
            expectedRevision: current.revision,
            categories: groups.flatMap((group) =>
              group.categories.map((name) => ({
                name,
                group: group.name,
                categoryId: `setup:${group.name}:${name}`,
              })),
            ),
          });
          await refresh();
        }}
        readyToAssign={view?.readyToAssign ?? 0}
        onComplete={() => {
          clearOnboarding(userId);
          window.location.assign(`${SHELL_PATH}?assign=1`);
        }}
        accounts={
          <>
            <AccountsCard
              banks={banks}
              accounts={cashAccounts}
              notice={notice}
              timezone={view?.budget.settings.timezone ?? "America/Los_Angeles"}
              onAdd={run}
            />
            <BankDialog />
          </>
        }
        partner={
          view && (
            <ShellDataProvider value={toShellData(state.data)}>
              <PartnerSettings />
            </ShellDataProvider>
          )
        }
      />
    </BankConnectionsProvider>
  );
}

function AccountsCard({
  banks,
  accounts,
  notice,
  timezone,
  onAdd,
}: {
  banks: ReturnType<typeof useBankConnections>;
  accounts: { id: string; name: string; balance: number }[];
  notice: string | null;
  timezone: string;
  onAdd: (command: Command) => Promise<void>;
}) {
  const [manual, setManual] = useState(false);
  return (
    <Card>
      <div className={styles.connect}>
        <LandmarkIcon size={15} className={styles.connectIcon} aria-hidden />
        <div className={styles.bankHead}>
          <h2 className={styles.cardHeading}>Connect your bank</h2>
          <p>
            {banks.available
              ? "Caishen never sees your bank password."
              : "Bank connections aren’t set up yet. Add an account by hand."}
          </p>
        </div>
        <Button
          variant="primary"
          disabled={!banks.available || banks.busy}
          onClick={() => banks.start()}
        >
          {banks.opening ? "Opening Plaid…" : "Connect a bank"}
        </Button>
      </div>
      {(banks.connections.length > 0 || accounts.length > 0) && (
        <ul className={styles.accountList}>
          {banks.connections.map((connection) => (
            <li key={connection.id} className={styles.accountRow}>
              <span className={styles.accountName}>
                {connection.institutionName ?? "Connected bank"}
              </span>
              <Button size="sm" onClick={() => banks.setUp(connection.id)}>
                Set up accounts
              </Button>
            </li>
          ))}
          {accounts.map((account) => (
            <li key={account.id} className={styles.accountRow}>
              <span className={styles.accountName}>{account.name}</span>
              <span className={styles.amount}>
                {formatMoney(account.balance)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className={styles.divider} />
      {manual ? (
        <ManualAccount
          onCancel={() => setManual(false)}
          onSave={async (command) => {
            await onAdd(command);
            setManual(false);
          }}
          timezone={timezone}
        />
      ) : (
        <div>
          <Button variant="quiet" onClick={() => setManual(true)}>
            <PlusIcon aria-hidden />
            Add an account by hand
          </Button>
        </div>
      )}
      {notice && (
        <p className={styles.bankNote} role="status">
          {notice}
        </p>
      )}
    </Card>
  );
}

function ManualAccount({
  onSave,
  onCancel,
  timezone,
}: {
  onSave: (command: Command) => Promise<void>;
  onCancel: () => void;
  timezone: string;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState("cash");
  const [balance, setBalance] = useState("");
  const [balanceError, setBalanceError] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [operationId] = useState(newId);
  const save = useCallback(async () => {
    const reading = readAmount(balance);
    if (!reading.ok) {
      setBalanceError(reading.message);
      setError(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const credit = kind === "credit";
      await onSave({
        type: "account.add",
        id: operationId,
        accountId: operationId,
        name: name.trim(),
        kind: credit ? "credit" : "cash",
        openingBalance: credit ? -Math.abs(reading.cents) : reading.cents,
        date: today(timezone),
      });
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Couldn’t add this account. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }, [balance, kind, name, onSave, operationId, timezone]);
  return (
    <form
      className={styles.manual}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className={styles.manualFields}>
        <Field label="Account name">
          <TextInput
            name="name"
            required
            maxLength={80}
            value={name}
            onChange={setName}
          />
        </Field>
        <Field label="Type">
          <Select
            name="kind"
            value={kind}
            onChange={setKind}
            options={[
              { value: "cash", label: "Checking or savings" },
              { value: "credit", label: "Credit card" },
            ]}
          />
        </Field>
        <Field label="Balance today" error={balanceError}>
          <AmountInput
            name="balance"
            value={balance}
            placeholder="0.00"
            onChange={(next) => {
              setBalance(next);
              setBalanceError(undefined);
            }}
          />
        </Field>
      </div>
      <p>For a credit card, enter the amount you owe.</p>
      {error && (
        <p className={batch.error} role="alert">
          {error}
        </p>
      )}
      <div className={batch.actions} data-end>
        <Button variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" disabled={busy}>
          {busy ? "Adding…" : "Add account"}
        </Button>
      </div>
    </form>
  );
}
