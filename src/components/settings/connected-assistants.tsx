"use client";

import { useState } from "react";
import { Button } from "~/components/ui/button";
import { useCopyText } from "~/components/ui/use-copy-text";
import { Select } from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import {
  SettingRow,
  SettingsDivider,
  SettingsSection,
} from "~/components/ui/settings";
import additions from "~/components/entry/settings.module.css";
import type { AssistantAccess } from "~/server/services/connected-assistants";
import { api, type RouterOutputs } from "~/trpc/react";

type Assistant = RouterOutputs["assistants"]["list"][number];

const ACCESS = [
  { value: "change", label: "Full access" },
  { value: "read", label: "Read only" },
  { value: "none", label: "Disconnected" },
] as const;

const DAY: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
const day = (at: Date) => at.toLocaleDateString("en-US", DAY);

export function ConnectedAssistants() {
  const assistants = api.assistants.list.useQuery();
  return (
    <SettingsSection
      heading="Connected assistants"
      intro="AI assistants like Claude or ChatGPT that you’ve signed in to Caishen. They work in your budget only when you ask them to."
    >
      <ConnectorAddress />
      {assistants.isPending && (
        <>
          <SettingsDivider />
          <SettingRow
            label={<Skeleton width={120} />}
            description={<Skeleton width={160} />}
          />
        </>
      )}
      {assistants.error && (
        <>
          <SettingsDivider />
          <SettingRow
            label="Assistant access"
            error="Couldn’t load connected assistants."
          >
            <Button
              disabled={assistants.isFetching}
              onClick={() => void assistants.refetch()}
            >
              Try again
            </Button>
          </SettingRow>
        </>
      )}
      {assistants.data?.map((assistant) => (
        <AssistantRow key={assistant.id} assistant={assistant} />
      ))}
    </SettingsSection>
  );
}

// The address an assistant app asks for when adding a connector.
function ConnectorAddress() {
  // Settings render only in the browser, inside the live shell.
  const [address] = useState(() =>
    typeof window === "undefined" ? null : `${window.location.origin}/mcp`,
  );
  const { copy, status } = useCopyText(address);
  return (
    <SettingRow
      label="Connect an assistant"
      description={
        <>
          Add a custom connector in your assistant with{" "}
          <span translate="no">{address ?? "…"}</span>, then sign in.
        </>
      }
      error={
        status === "failed"
          ? "Couldn’t copy. Select the address and copy it instead."
          : null
      }
    >
      <Button disabled={!address || status === "copying"} onClick={copy}>
        {status === "copied" ? "Copied" : "Copy address"}
      </Button>
    </SettingRow>
  );
}

// What one assistant may do. Disconnected is one of the choices, so allowing
// it again is the same control.
function AssistantRow({ assistant }: { assistant: Assistant }) {
  const utils = api.useUtils();
  const [pending, setPending] = useState<AssistantAccess | null>(null);
  const setAccess = api.assistants.setAccess.useMutation({
    onMutate: ({ access }) => setPending(access),
    onSettled: async () => {
      await utils.assistants.list.invalidate();
      setPending(null);
    },
  });
  const access = pending ?? assistant.access;
  const lastUsed = `Last used ${day(assistant.lastUsedAt)}.`;
  return (
    <>
      <SettingsDivider />
      <SettingRow
        label={assistant.name}
        description={
          access === "none"
            ? `Can’t read or change your budget. ${lastUsed}`
            : lastUsed
        }
        error={setAccess.error?.message}
      >
        <div className={additions.rowWell}>
          <Select
            value={access}
            onChange={(next) => {
              const chosen = ACCESS.find((option) => option.value === next);
              if (chosen)
                setAccess.mutate({ id: assistant.id, access: chosen.value });
            }}
            options={ACCESS}
          />
        </div>
      </SettingRow>
    </>
  );
}
