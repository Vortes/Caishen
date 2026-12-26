import { touch } from "./touch";
import { handoff, followups } from "./handoff";
import { delivery } from "./delivery";
import { preview } from "./preview";
import { setup } from "./setup";
import { testing } from "./testing";

export const scenarios = [
  ...followups,
  ...handoff,
  ...setup,
  ...delivery,
  ...preview,
  ...testing,
  ...touch,
];
