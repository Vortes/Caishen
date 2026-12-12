// The cached document contains no identity. Read this device's saved rows
// while React loads, or start the authenticated download on a new device.
import { rememberedUser } from "../auth/remembered-user";
import { startBudget, type BudgetScript } from "./startup";

const script = document.currentScript as BudgetScript;
const { build, overview } = script.dataset;
if (build) {
  script.budget = startBudget({
    userId: rememberedUser(),
    clientBuild: build,
    overview,
    url: location.origin + "/api/trpc",
    fetch: window.fetch.bind(window),
  });
}
