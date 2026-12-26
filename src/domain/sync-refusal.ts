const refusalKinds = [
  "rejected",
  "conflict",
  "revertRefused",
  "staleClient",
  "noBudget",
] as const;

export type SyncErrorKind = (typeof refusalKinds)[number];

export function isSyncErrorKind(value: unknown): value is SyncErrorKind {
  return refusalKinds.some((kind) => kind === value);
}
