"use client";

import { CircleAlertIcon, CircleCheckIcon, MailIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "~/components/ui/button";
import { api } from "~/trpc/react";
import { EntryPage } from "./entry-page";
import { Brand } from "./brand";
import styles from "./unsubscribe.module.css";
import batch from "./entry.module.css";

export function EmailUnsubscribe({ token }: { token: string }) {
  const subscription = api.budget.emailSubscription.useQuery(
    { token },
    { retry: false },
  );
  const preferences = api.useUtils().budget.emailSubscription;
  const change = api.budget.setEmailSubscription.useMutation({
    onSuccess: async ({ enabled }, { token }) => {
      await preferences.cancel({ token });
      preferences.setData(
        { token },
        (current) => current && { ...current, enabled },
      );
    },
  });
  const enabled = subscription.data?.enabled;
  const changed =
    change.isSuccess &&
    change.variables.token === token &&
    change.data.enabled === enabled;
  const saveError = change.variables?.token === token ? change.error : null;
  const code = (subscription.error ?? saveError)?.data?.code;
  const broken = code === "NOT_FOUND" || code === "BAD_REQUEST";
  const unavailable = broken || subscription.isError;
  const Icon = unavailable
    ? CircleAlertIcon
    : subscription.isPending || (enabled && !changed)
      ? MailIcon
      : CircleCheckIcon;
  let title: string;
  let body: string;
  if (broken) {
    title = "This link doesn’t work anymore";
    body =
      "It may have expired or been cut short. Sign in to manage daily emails in Settings.";
  } else if (subscription.isError) {
    title = "Couldn’t load your email preferences";
    body = "Try again or sign in to manage daily emails in Settings.";
  } else if (subscription.isPending) {
    title = "Opening your email preferences…";
    body = "";
  } else {
    title = enabled
      ? changed
        ? "Daily emails are back on"
        : "Turn off the daily email?"
      : changed
        ? "You’re unsubscribed"
        : "Daily emails are already off";
    body = `${enabled ? "Daily review emails go to" : "No more daily review emails will be sent to"} ${subscription.data.email}. Your budget and bank updates keep working.`;
  }
  return (
    <EntryPage>
      <div className={styles.page}>
        <Brand />
        <main className={styles.card}>
          <div className={styles.message}>
            <span className={styles.icon}>
              <Icon size={20} aria-hidden />
            </span>
            <div className={styles.text}>
              <h1 className={styles.title} aria-live="polite">
                {title}
              </h1>
              {body && <p className={styles.body}>{body}</p>}
              {!unavailable && saveError && (
                <p className={batch.error} role="alert">
                  {saveError.message}
                </p>
              )}
              <div className={batch.actions}>
                {subscription.isError && !broken && (
                  <Button
                    variant="primary"
                    disabled={subscription.isFetching}
                    onClick={() => void subscription.refetch()}
                  >
                    Try again
                  </Button>
                )}
                {!unavailable && subscription.data && (
                  <Button
                    variant="primary"
                    disabled={change.isPending || subscription.isFetching}
                    onClick={() => change.mutate({ token, enabled: !enabled })}
                  >
                    {change.isPending
                      ? "Saving…"
                      : enabled
                        ? "Turn off daily emails"
                        : "Turn daily emails back on"}
                  </Button>
                )}
                <Button asChild>
                  <Link href="/sign-in">Sign in to Caishen</Link>
                </Button>
              </div>
            </div>
          </div>
        </main>
      </div>
    </EntryPage>
  );
}
