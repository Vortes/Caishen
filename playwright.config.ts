import { playwrightConfig } from "./playwright.shared";

export default playwrightConfig("shell", [
  {
    name: "critical-shell",
    testMatch: "shell-*.spec.ts",
    // This spec compares painted glyphs pixel for pixel. Text is drawn
    // differently on each system, and the pixels were matched on macOS,
    // where the app is built and reviewed.
    testIgnore:
      process.platform === "darwin"
        ? []
        : "shell-register-edit-in-place.spec.ts",
  },
  { name: "api-smoke", testMatch: "api-authorization.spec.ts" },
]);
