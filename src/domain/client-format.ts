// Bump CLIENT_FORMAT to start a fresh browser cache and MINIMUM_CLIENT_FORMAT
// to refuse older clients. Format 14 keeps excluded balances out of the budget.
export const CLIENT_FORMAT = 14;
export const MINIMUM_CLIENT_FORMAT = 14;
export const CLIENT_FORMAT_HEADER = "x-caishen-client-format";
export const VIEWER_HEADER = "x-caishen-viewer";
export const REVISION_HEADER = "x-caishen-revision";
