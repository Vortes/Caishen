import { EmailUnsubscribe } from "~/components/entry/email-unsubscribe";
import { TRPCReactProvider } from "~/trpc/react";

export const metadata = {
  title: "Daily email · Caishen",
  robots: { index: false },
};

export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  return (
    <TRPCReactProvider>
      <EmailUnsubscribe token={typeof token === "string" ? token : ""} />
    </TRPCReactProvider>
  );
}
