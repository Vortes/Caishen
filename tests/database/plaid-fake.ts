import type { TestContext } from "node:test";

// Plaid at the external HTTP boundary for database tests. Response bodies
// follow the shapes Plaid documents, including the fields it sends as null,
// and every response names its request the way Plaid's do. Each test passes
// only the values it is about.

type MockTracker = TestContext["mock"];
type Body = Record<string, unknown>;

/** One account as /accounts/get and /transactions/sync list it. */
export function plaidAccount(account: {
  account_id: string;
  name?: string;
  official_name?: string | null;
  mask?: string | null;
  type?: string;
  subtype?: string | null;
  persistent_account_id?: string;
  balances?: {
    current?: number | null;
    available?: number | null;
    limit?: number | null;
    iso_currency_code?: string | null;
    unofficial_currency_code?: string | null;
  };
}) {
  const { balances, ...rest } = account;
  return {
    name: "Checking",
    official_name: null,
    mask: "0000",
    type: "depository",
    subtype: "checking",
    ...rest,
    balances: {
      current: 0,
      available: null,
      limit: null,
      iso_currency_code: "USD",
      unofficial_currency_code: null,
      ...balances,
    },
  };
}

/** One transaction as /transactions/sync adds or modifies it. */
export function plaidTransaction(transaction: {
  transaction_id: string;
  account_id: string;
  amount: number;
  date: string;
  name: string;
  pending?: boolean;
  pending_transaction_id?: string | null;
  authorized_date?: string | null;
  merchant_name?: string | null;
  iso_currency_code?: string | null;
  unofficial_currency_code?: string | null;
}) {
  return {
    pending: false,
    pending_transaction_id: null,
    authorized_date: null,
    authorized_datetime: null,
    datetime: null,
    merchant_name: null,
    merchant_entity_id: null,
    logo_url: null,
    website: null,
    iso_currency_code: "USD",
    unofficial_currency_code: null,
    account_owner: null,
    check_number: null,
    transaction_code: null,
    payment_channel: "other",
    ...transaction,
  };
}

/** A /transactions/sync page that completes the update. */
export function transactionsSyncResponse(page: Body = {}) {
  return {
    added: [],
    modified: [],
    removed: [],
    accounts: [],
    next_cursor: "next",
    has_more: false,
    transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
    ...page,
  };
}

/** /accounts/get for an Item at one institution. */
export function accountsGetResponse(
  accounts: ReturnType<typeof plaidAccount>[] = [],
  item: {
    institution_id?: string | null;
    institution_name?: string | null;
  } = {},
) {
  return {
    accounts,
    item: {
      item_id: "fake-item",
      institution_id: "ins_fake",
      institution_name: "Fake Bank",
      webhook: null,
      error: null,
      available_products: [],
      billed_products: ["transactions"],
      products: ["transactions"],
      consent_expiration_time: null,
      update_type: "background",
      ...item,
    },
  };
}

/** /item/get for a healthy Item unless told otherwise. */
export function itemGetResponse(
  health: {
    consent_expiration_time?: string | null;
    error?: Body | null;
    last_successful_update?: string | null;
    last_failed_update?: string | null;
  } = {},
) {
  return {
    item: {
      item_id: "fake-item",
      institution_id: "ins_fake",
      webhook: null,
      error: health.error ?? null,
      available_products: [],
      billed_products: ["transactions"],
      products: ["transactions"],
      consent_expiration_time: health.consent_expiration_time ?? null,
      update_type: "background",
    },
    status: {
      transactions: {
        last_successful_update: health.last_successful_update ?? null,
        last_failed_update: health.last_failed_update ?? null,
      },
      last_webhook: null,
    },
  };
}

/** A Plaid error response, which names its request like every other. */
export function plaidError(
  errorCode: string,
  status = 400,
  requestId = `error-${errorCode}`,
) {
  return Response.json(
    {
      error_type: "ITEM_ERROR",
      error_code: errorCode,
      error_message: "fake Plaid error",
      display_message: null,
      request_id: requestId,
    },
    { status },
  );
}

export interface PlaidRequest {
  path: string;
  body: Body;
}

/** A path's answer: a body Plaid sends with 200, or a whole Response. */
type Answer = Body | Response;
type Handler = (request: PlaidRequest) => Answer | Promise<Answer>;

/**
 * Answers Plaid requests by path, each response carrying a request_id unless
 * the answer names its own. A path without a handler fails the request.
 * Returns the requests in the order they arrived.
 */
export function mockPlaid(
  tracker: MockTracker,
  handlers: Partial<Record<string, Handler>>,
) {
  const requests: PlaidRequest[] = [];
  tracker.method(
    globalThis,
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (!/^(sandbox|production)\.plaid\.com$/.test(url.hostname))
        throw new Error(`Unexpected request outside Plaid: ${url.origin}`);
      const request = {
        path: url.pathname,
        body: JSON.parse(init?.body as string) as Body,
      };
      requests.push(request);
      const handler = handlers[request.path];
      if (!handler)
        throw new Error(`Unexpected Plaid request: ${request.path}`);
      const answer = await handler(request);
      if (answer instanceof Response) return answer;
      return Response.json({
        request_id: `fake-${request.path.slice(1).replaceAll("/", "-")}-${requests.length}`,
        ...answer,
      });
    },
  );
  return requests;
}

/** The access token a request to Plaid names. */
export const accessToken = (request: PlaidRequest) =>
  request.body.access_token as string;
