import type { RouterOutputs } from "~/trpc/react";

export type Overview = RouterOutputs["budget"]["overview"];
type ReadyOverview = Extract<Overview, { status: "ready" }>;
export const readyOverview = (
  overview: Partial<ReadyOverview> = {},
): ReadyOverview => ({
  status: "ready",
  services: [],
  connections: [],
  imports: [],
  partnerFirstName: null,
  partnerImageUrl: null,
  ...overview,
});
