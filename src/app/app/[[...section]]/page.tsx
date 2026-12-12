import { type Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { LiveAppShell } from "~/components/app-shell/live-app-shell";
import { ShellFallback } from "~/components/app-shell/shell-skeleton";
import { EarlyReadScript } from "~/components/sync/early-read";
import {
  fixedShellPaths,
  screenAt,
  settingsPageAt,
  SHELL_PATH,
} from "~/components/workspace/routes";

export const metadata: Metadata = {
  title: "Caishen",
  robots: { index: false },
};

export function generateStaticParams() {
  return fixedShellPaths.map((path) => ({
    section: path.slice(SHELL_PATH.length).split("/").filter(Boolean),
  }));
}

// All shell addresses share the same budget client and saved layout. The
// document is static: it says nothing about who is opening it or the query
// they opened it with, so it is the same for everyone, comes from a cache,
// and never waits on the server. The shell reads both in the browser.
export default async function AppPage({
  params,
}: {
  params: Promise<{ section?: string[] }>;
}) {
  const { section } = await params;
  const pathname = [
    SHELL_PATH,
    ...(section ?? []).map(encodeURIComponent),
  ].join("/");
  if (!screenAt(pathname) && !settingsPageAt(pathname)) notFound();
  return (
    <>
      <EarlyReadScript />
      <Suspense fallback={<ShellFallback />}>
        <LiveAppShell />
      </Suspense>
    </>
  );
}
