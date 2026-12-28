import { playwrightConfig } from "./playwright.shared";

export default playwrightConfig("bank-link", [
  {
    name: "bank-link",
    testMatch: [
      "bank-link.spec.ts",
      "bank-account-lifecycle.spec.ts",
      "bank-settlement.spec.ts",
      "bank-remembered-share.spec.ts",
      "bank-pending-payment.spec.ts",
    ],
  },
]);
