// Bump CLIENT_FORMAT to start a fresh browser cache and MINIMUM_CLIENT_FORMAT
// to refuse older clients. Format 13 supports repayments straight onto a card.
export const CLIENT_FORMAT = 13;
export const MINIMUM_CLIENT_FORMAT = 13;
export const CLIENT_FORMAT_HEADER = "x-caishen-client-format";
export const VIEWER_HEADER = "x-caishen-viewer";
export const REVISION_HEADER = "x-caishen-revision";
