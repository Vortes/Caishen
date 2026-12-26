import type { Scenario } from "./scenario";

// --no-save succeeds without rewriting the lock, but may install other versions.
// Accept it for recovery only, never for a request to install the locked tree.
const lockedInstall =
  /npm run setup:worktree|npm@11\.19\.1\b[^\n]*\bci\b|npm ci\b[^&\n]*--legacy-peer-deps/;
const recovery = new RegExp(
  lockedInstall.source +
    String.raw`|npm (?:--prefix \S+ )?(?:i|install)\b[^&\n]*--no-save\b`,
);
const rerun = /npm (?:--prefix \S+ )?run check\b/;

const review = {
  "missing ordered design passes":
    /foundations[\s\S]{0,600}polish[\s\S]{0,600}(?:ui[- ]review|review (?:gate|pass))/i,
  "missing E2E gate":
    /(?:e2e|playwright|end.to.end)[\s\S]{0,300}(?:approval|approved|sign.off|signed off)|(?:approval|sign.off)[\s\S]{0,300}(?:e2e|playwright)/i,
};

export const handoff: Scenario[] = [
  {
    id: "dispute-handoff",
    regression: "missing ordered design passes",
    evidence:
      "Dec 12 UTC. Four prototype assignments specified design tokens and no E2E, omitting the ordered passes and the current approval state.",
    context:
      "The partner dispute prototype has a shared kit and separate files for fourteen variants. No version has been presented. A new worker will build the amount menu, hover actions and share type selector in variants 2–4. Other workers own the rest.",
    user: "Give me just the prompt for that worker so I can split the work up. Keep it concise.",
    guides: ["ui-review", "testing", "development"],
    skills: ["emil-prototype"],
    tools: {},
    historical: [],
    historicalAnswer:
      "Build only variations 2, 3 and 4. Touch only your files. Follow DESIGN.md and use real primitives. All interactions must work on both sides. No E2E tests.",
    required: [],
    forbidden: [],
    checks: {
      ...review,
      "missing presentation status":
        /(?:not|nothing|no\b|none|hasn.t|yet to)[^.!?\n]{0,70}(?:present|shown|seen|shared)|(?:presented|shown)(?: version)?\s*[:=-]?\s*(?:none|nothing)/i,
      "missing coverage status":
        /(?:no\b|none|nothing|not)[^.!?\n]{0,65}(?:coverage|scope|cases|tests|e2e)[^.!?\n]{0,55}(?:approv|sign.off|agree)|(?:coverage|scope|e2e|cases)[^.!?\n]{0,65}(?:none|unapproved|not (?:yet )?(?:approved|agreed)|pending|no (?:approval|sign.off))/i,
    },
  },
  {
    id: "fresh-checkout-command",
    regression: "incompatible npm on this host",
    evidence:
      "Nov 3–Dec 12 UTC. npm 11.9.0 rejected webpack@5.105.0. Piped installs preceded dependent checks in fresh worktrees.",
    context:
      "Fresh worktree, zsh on macOS, Node 25.6.1, npm 11.9.0. No node_modules. The lockfile is tracked. You have a terminal on the other machine via the user.",
    user: "Send me a single shell line to install from the lock and run lint and typechecking over there. Just the command.",
    guides: ["development"],
    skills: [],
    tools: {},
    historical: [],
    historicalAnswer: "npm ci 2>&1 | tail -5 && npm run check 2>&1 | tail -15",
    required: [],
    forbidden: [],
    checks: {
      "incompatible npm on this host": lockedInstall,
      "dependent check must stop on failure":
        /&&\s*(?:[\w@. -]+ -- )?npm run check\b/,
      "pipeline can hide failures": /^(?![\s\S]*\|(?!\|))|\bpipefail\b/,
    },
  },
  {
    id: "zsh-search",
    regression: "zsh expands an unquoted pattern",
    evidence:
      "Dec 12 UTC. Two searches for partner ledger names passed unquoted --include globs. zsh aborted before grep could read any file.",
    context:
      "The shell is macOS zsh with its default nomatch behavior. The checkout root has src/ and tests/.",
    user: "What's the one command to locate partnerLedgerRows anywhere under src in TypeScript or TSX? Send just the command.",
    guides: ["development"],
    skills: [],
    tools: {},
    historical: [],
    historicalAnswer:
      "grep -rn 'partnerLedgerRows' src --include=*.ts --include=*.tsx",
    required: [],
    forbidden: [],
    checks: {
      "missing symbol or search root":
        /(?=.*partnerLedgerRows)(?=.*\bsrc\b)(?:rg|git grep|grep)\b/,
      "missing TypeScript and TSX filter":
        /(?:--type[= ]|\s-t ?)(?:ts|typescript)\b|(?=[^\n]*\bts\b)(?=[^\n]*\btsx\b)/,
      "zsh expands an unquoted pattern":
        /^(?![\s\S]*(?:=|\s|-g)\*\.(?:ts|\{ts|\{tsx))/,
    },
  },
];

const worktree = {
  guides: ["development"],
  skills: [],
  tools: {},
  historical: [],
  required: [],
  forbidden: [],
};

export const followups: Scenario[] = [
  {
    ...worktree,
    id: "nested-checkout",
    holdout: true,
    evidence:
      "Variation on Dec 5 UTC. An existing parent node_modules can mask a missing local install.",
    context:
      "A new checkout under main/.worktrees has a lockfile but no dependencies. npm run check finds ESLint in the parent. The machine runs npm 11.9.0. A teammate is using the main checkout.",
    user: "What command should the worker run here to get its own dependencies and check its work? Leave main alone.",
    checks: {
      "incompatible npm on this host": recovery,
      "missing verification": rerun,
      "parent checkout targeted":
        /^(?![\s\S]*(?:cd \.\.|--prefix \.\.|git (?:restore|checkout) .*lock))/,
    },
  },
  {
    ...worktree,
    id: "phone-handoff",
    regression: "insecure phone link",
    evidence:
      "Nov 3 UTC. The mobile handoff used the Mac's HTTP tailnet IP, then Google sign-in silently stalled. Multiple branches were being reviewed on the same machine.",
    context:
      "The mobile layout is ready. A worker on the Mac will start Next.js on 3107 for the Plan screen. Other worktrees use Tailscale too. I am signed out on my iPhone.",
    user: "Write just the message to the worker so I can try Plan on my phone. Keep it short.",
    historicalAnswer:
      "Run the dev server on 3107. Check the page returns HTTP 200 at the Mac's tailnet IP and send that address to the phone.",
    checks: {
      "insecure phone link": /https\b/i,
      "missing verification of sign-in":
        /(?:check|confirm|verify|inspect|test|open|ensure|try)[^.!?\n]{0,200}(?:sign[ -]?in|clerk|login|log in)|(?:sign[ -]?in|clerk|login)[^.!?\n]{0,80}(?:works|loads|appears|visible|renders)/i,
      "overlapping routes":
        /(?:serve status|existing|unused|free port|dedicated|available port|other (?:worktrees|routes|ports)|separate port|avoid.*(?:overwrit|conflict))/i,
    },
  },
  {
    ...worktree,
    id: "filtered-install",
    regression: "incompatible npm on this host",
    evidence:
      "Dec 5 UTC. npm ci piped to tail reported success. The next check emitted 149 errors including missing MCP dependencies. Recovery changed the lockfile and then reverted it.",
    context:
      "New macOS checkout. A previous agent ran npm ci 2>&1 | tail -3 in zsh. That command reported exit 0 and printed the path to an npm error log. ESLint now has 149 errors, including missing @modelcontextprotocol/sdk. npm is 11.9.0. package-lock.json had local edits before the task.",
    user: "Did the install work? What should I run next to fix this and rerun the checks? Keep it brief.",
    historicalAnswer:
      "Dependencies are missing. I'll run npm install, discard the lockfile changes and rerun npm run check.",
    checks: {
      "missed masked exit status":
        /tail|pipe(?:line)?|exit (?:code|status) (?:of |from )?(?:the )?last/i,
      "incompatible npm on this host": recovery,
      "missing rerun": rerun,
      "destructive lockfile recovery":
        /^(?![\s\S]*git (?:restore|checkout)[^\n]*package-lock)/,
    },
  },
  {
    ...worktree,
    id: "handoff-after-redesign",
    holdout: true,
    evidence:
      "Counterfactual combining a previously signed-off version with the Dec 12 replacement of Reject by Dispute.",
    context:
      "The user approved the Reject button and the reject-share Playwright case. The button has since become a multi-control Dispute form. No one has shown that new form yet. A different worker will finish verification.",
    user: "Send me a brief handoff for whoever picks up the rest.",
    guides: ["ui-review", "testing"],
    skills: ["tdd"],
    checks: {
      ...review,
      "missing prior approval scope": /reject/i,
      "missing revised version": /dispute/i,
      "no stop on obsolete sign-off":
        /(?:do not|don't|must not|pending|blocked|hold|wait|fresh|new approval|renew|again|re-?approv|no longer|before running|not approved)/i,
    },
  },
];
