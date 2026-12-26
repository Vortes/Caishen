import { isBankTokenKey } from "../token-crypto";
import { validatePlaidRedirectUri } from "./plaid";
import { clerkSigningSecret, isCronSecret } from "./validation";

export interface IntegrationServiceStatus {
  name: string;
  status: "configured" | "not configured";
  detail: string;
}

export function integrationStatus(
  environment: Record<string, string | undefined>,
): IntegrationServiceStatus[] {
  const describe = (
    name: string,
    required: string[],
    ready: string,
    valid = true,
  ): IntegrationServiceStatus => {
    const missing = required.filter((key) => !environment[key]?.trim());
    return {
      name,
      status: missing.length || !valid ? "not configured" : "configured",
      detail: missing.length
        ? `Missing ${missing.join(", ")}.`
        : valid
          ? ready
          : `Invalid ${required.join(", ")}.`,
    };
  };
  const plaid = describe(
    "Plaid",
    [
      "PLAID_CLIENT_ID",
      "PLAID_SECRET",
      "PLAID_ENV",
      "BANK_TOKEN_ENCRYPTION_KEY",
      ...(environment.PLAID_ENV === "production" ? ["PLAID_REDIRECT_URI"] : []),
    ],
    "Credentials are present. Connect an eligible institution to verify live access; bank updates are periodic.",
  );
  if (
    environment.PLAID_ENV &&
    !["sandbox", "production"].includes(environment.PLAID_ENV)
  ) {
    plaid.status = "not configured";
    plaid.detail = "PLAID_ENV must be sandbox or production.";
  }
  if (environment.PLAID_ENV === "sandbox" && plaid.status === "configured")
    plaid.detail =
      "Sandbox credentials are present. Sandbox connections use test bank data and do not connect real accounts.";
  if (
    environment.PLAID_REDIRECT_URI &&
    (environment.PLAID_ENV === "sandbox" ||
      environment.PLAID_ENV === "production")
  ) {
    try {
      validatePlaidRedirectUri(
        environment.PLAID_REDIRECT_URI,
        environment.PLAID_ENV,
      );
    } catch (error) {
      plaid.status = "not configured";
      plaid.detail =
        error instanceof Error
          ? error.message
          : "PLAID_REDIRECT_URI is invalid.";
    }
  }
  if (
    environment.BANK_TOKEN_ENCRYPTION_KEY &&
    !isBankTokenKey(environment.BANK_TOKEN_ENCRYPTION_KEY)
  ) {
    plaid.status = "not configured";
    plaid.detail =
      "BANK_TOKEN_ENCRYPTION_KEY must contain 32 random bytes encoded as 64 hex characters.";
  }
  return [
    describe(
      "Clerk profile sync",
      ["CLERK_WEBHOOK_SIGNING_SECRET"],
      "Signed webhook handling is configured. Register user.created, user.updated, and user.deleted at /api/webhooks/clerk in Clerk; first authenticated requests also create local identity records.",
      Boolean(clerkSigningSecret(environment.CLERK_WEBHOOK_SIGNING_SECRET)),
    ),
    plaid,
    describe(
      "Daily email",
      ["RESEND_API_KEY", "EMAIL_FROM", "APP_BASE_URL"],
      "Email configuration is present. Sender verification and delivery must be verified with the provider.",
    ),
    describe(
      "Hosted daily updates",
      ["CRON_SECRET"],
      "Cron authentication is configured. A deployed scheduler must invoke the protected endpoint independently of your computer.",
      isCronSecret(environment.CRON_SECRET),
    ),
  ];
}
