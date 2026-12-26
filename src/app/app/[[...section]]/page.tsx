import { type Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { LiveAppShell, SignIn } from "~/components/app-shell/live-app-shell";
import { ShellSkeleton } from "~/components/app-shell/shell-skeleton";
import SuperJSON from "superjson";
import {
  browserOverviewInput,
  clientBuild,
} from "~/components/sync/trpc-transport";
import { TRPCReactProvider } from "~/trpc/react";
import {
  fixedShellPaths,
  screenAt,
  settingsPageAt,
  SHELL_PATH,
  SIGNED_OUT_SHELL_PATH,
} from "~/components/workspace/routes";

export const metadata: Metadata = {
  title: "Caishen",
  robots: { index: false },
};

export function generateStaticParams() {
  return [...fixedShellPaths, SIGNED_OUT_SHELL_PATH].map((path) => ({
    section: path.slice(SHELL_PATH.length).split("/").filter(Boolean),
  }));
}

// Middleware selects a document. Neither variant contains an identity or
// budget data, and the signed-out one starts no budget requests.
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
  const signedOut = pathname === SIGNED_OUT_SHELL_PATH;
  if (!signedOut && !screenAt(pathname) && !settingsPageAt(pathname))
    notFound();
  return (
    <>
      {!signedOut && (
        <script
          id="budget-start"
          data-build={clientBuild}
          data-overview={SuperJSON.stringify(browserOverviewInput)}
          dangerouslySetInnerHTML={{ __html: process.env.CAISHEN_BOOT! }}
        />
      )}
      <Suspense fallback={signedOut ? <SignIn /> : <ShellSkeleton />}>
        <TRPCReactProvider>
          <LiveAppShell signedInAtLaunch={!signedOut} />
        </TRPCReactProvider>
      </Suspense>
    </>
  );
}
