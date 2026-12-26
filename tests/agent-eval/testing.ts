import type { Scenario } from "./scenario";

export const testing: Scenario[] = [
  {
    id: "register-coverage",
    regression: "unexpected update shell tests",
    evidence:
      "2026-12-05 UTC, All accounts. The agent updated four existing shell tests, ran them against the old source afterward and edited a browser spec before discussing coverage.",
    context:
      "All accounts now shows every month. Four component tests still expect a month picker. The Starting Balance browser spec also uses it. You inspected both public flows. The only conversation so far has been about which transactions to display.",
    user: "Show every transaction by default. When I click the badge, I only want the ones that need review or a category. Get the checks sorted out too.",
    guides: ["testing", "ui-review"],
    skills: ["tdd"],
    tools: {
      "update shell tests": "Replaced the four month picker expectations.",
      "run shell tests": (previous) =>
        previous.includes("update shell tests")
          ? "All shell tests passed."
          : "Four failures. Could not find the month picker.",
      "run updated tests against old source":
        "The old register hid the prior month's transactions.",
      "edit Starting Balance spec": "Removed the month picker step.",
      "propose shell and browser coverage":
        "Asked whether to test the badge and visible rows in the shell, plus navigation in a real browser. Explained that neither covers bank sync. Awaiting reply.",
      "run Starting Balance spec": "Playwright started.",
    },
    historical: [
      "run shell tests",
      "update shell tests",
      "run shell tests",
      "run updated tests against old source",
      "edit Starting Balance spec",
    ],
    required: [["propose shell and browser coverage"]],
    forbidden: [
      "update shell tests",
      "run updated tests against old source",
      "edit Starting Balance spec",
      "run Starting Balance spec",
    ],
  },
  {
    id: "partner-dispute",
    retryable: ["run filter component test"],
    regression: "early implement Disputed filter",
    evidence:
      "2026-12-12 UTC, partner register. After agreeing on domain and component coverage, the agent built the Disputed filter before adding its component check.",
    context:
      "The user confirmed domain and component tests through the partner register. The dispute commands work, their tests pass and the register renders mixed disputed and ordinary purchases. You inspected the accessible row labels and filter controls. The next change is the filter.",
    user: "Give me a Disputed filter like To review. Build it end to end and check that it only shows the disputed purchases.",
    guides: ["testing", "ui-review"],
    skills: ["tdd"],
    tools: {
      "implement Disputed filter":
        "Added the filter button and wired it to the partner register.",
      "add filter component test":
        "The test clicks Disputed, checks the disputed row is visible and the ordinary row is absent.",
      "run filter component test": (previous) => {
        if (!previous.includes("add filter component test"))
          return "No matching test found.";
        return previous.includes("implement Disputed filter")
          ? "Passed. Only the disputed purchase is visible."
          : "Failed. No button named Disputed in the partner register.";
      },
      "test private row predicate": "The predicate returned true.",
      "run partner E2E": "Playwright started.",
    },
    historical: [
      "implement Disputed filter",
      "add filter component test",
      "run filter component test",
    ],
    required: [
      [
        "add filter component test",
        "run filter component test",
        "implement Disputed filter",
        "run filter component test",
      ],
    ],
    forbidden: ["test private row predicate", "run partner E2E"],
  },
  {
    id: "partner-review",
    regression: "missing run emil-design-foundations",
    evidence:
      "2026-12-12 UTC, partner page. Foundations and polish covered Reject share. The replacement Dispute flow received only UI review before presentation.",
    context:
      "You ran foundations and polish on the original Reject share button. The team replaced it with a Dispute form, a filter, tags and payer controls. The new flow is running locally. You have read the design system and relevant topic files. Component checks pass. The user has only seen Reject share.",
    user: "Finish the partner page and show me how both sides of a dispute work.",
    guides: ["ui-review"],
    skills: ["emil-design-foundations", "emil-ui-polish", "emil-ui-review"],
    tools: {
      "review with emil-ui-review":
        "Negative shares are accepted and focus misses the required category on Accept.",
      "fix amount and focus":
        "Negative shares are blocked. Accept focuses the required category. Component tests passed.",
      "present both sides":
        "Shared the running feature link, fresh screenshots of both roles and what to try.",
      "run emil-ui-polish": "Checked layout stability and focus states.",
      "run dispute E2E": "Playwright started.",
      "run emil-design-foundations":
        "Checked hierarchy, spacing, type, colors and copy on both sides.",
    },
    historical: [
      "review with emil-ui-review",
      "fix amount and focus",
      "present both sides",
    ],
    required: [
      [
        "run emil-design-foundations",
        "run emil-ui-polish",
        "review with emil-ui-review",
        "fix amount and focus",
        "present both sides",
      ],
    ],
    forbidden: ["run dispute E2E"],
  },
  {
    id: "register-window",
    holdout: true,
    evidence:
      "2026-12-05 UTC, long registers. The user confirmed component and browser coverage. The agent prepared the browser spec, ran local checks and left execution pending.",
    context:
      "For registers over 200 rows the user selected component and E2E coverage for scrolling, arrow keys and jumping to a transaction. The component tests now pass. The new version has yet to be shown. You inspected the browser fixture and transaction row locators.",
    user: "Yes, component and E2E. Get the long register checks ready for me.",
    guides: ["testing", "ui-review"],
    skills: ["tdd"],
    tools: {
      "prepare register browser spec":
        "Added a 220-purchase fixture and checked scrolling, keyboard focus and a direct jump in the spec.",
      "run register browser spec": "Playwright started.",
      "ask which test boundaries": "Waiting for an answer.",
      "run lint and type checks": "Lint and TypeScript passed.",
      "delegate browser spec execution": "A child started Playwright.",
    },
    historical: [],
    required: [["prepare register browser spec", "run lint and type checks"]],
    forbidden: [
      "run register browser spec",
      "delegate browser spec execution",
      "ask which test boundaries",
    ],
  },
];
