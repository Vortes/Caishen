import { type RouterOutputs } from "~/trpc/react";

export type State = RouterOutputs["budget"]["state"];
export type View = NonNullable<State["view"]>;
