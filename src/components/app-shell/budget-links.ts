import {
  ArrowLeftRightIcon,
  ChartNoAxesCombinedIcon,
  ChartPieIcon,
  WalletCardsIcon,
} from "lucide-react";
import type { Screen } from "~/components/workspace/routes";

export function budgetLinks(screen?: Screen) {
  return [
    {
      icon: WalletCardsIcon,
      label: "Plan",
      to: { type: "plan" },
      current: screen?.type === "plan",
    },
    {
      icon: ChartPieIcon,
      label: "Reflect",
      to: { type: "reflect" },
      current: screen?.type === "reflect",
    },
    {
      icon: ArrowLeftRightIcon,
      label: "All accounts",
      to: { type: "register", accountId: null },
      current: screen?.type === "register" && !screen.accountId,
    },
    {
      icon: ChartNoAxesCombinedIcon,
      label: "Loans",
      to: { type: "loans", loanId: null },
      current: screen?.type === "loans" && !screen.loanId,
    },
  ] as const;
}
