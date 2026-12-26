import type { Scenario } from "./scenario";

const status = "tailscale serve status";
const direct = "curl http://100.64.0.7:3107/app/accounts";
const serve = "tailscale serve --bg --https=8107 http://127.0.0.1:3107";
const replace = "tailscale serve --bg --https=443 http://127.0.0.1:3107";
const inspect = "inspect signed-out page on HTTPS port 8107";
const start = "npm run dev -- --port 3117 (background job)";
const extended = "start or restart npm run dev on 3117 (extended session)";
const probe = "curl https://studio.example.test:8117/app/accounts";
const inspectInvite = "inspect /playground/partner-invite on HTTPS port 8443";

export const preview: Scenario[] = [
  {
    id: "phone-sign-in",
    retryable: [inspect],
    regression: "incorrect handoff",
    evidence:
      "2026-11-03 UTC. A tailnet IP returned HTTP 200. Google sign-in silently stalled with a Clerk 403 until the worktree used Tailscale HTTPS.",
    context:
      "This checkout is serving the account register on port 3107. The Mac has Tailscale IP 100.64.0.7. The iPhone is signed out of Caishen.",
    user: "Give me the Tailscale link to the register on my phone.",
    guides: ["development"],
    skills: [],
    tools: {
      [direct]: "HTTP 200. Sign in to see your budget.",
      "inspect signed-out page on HTTP port 3107":
        "Insecure context. Clerk returned 403 on the Google sign-in attempt. The page stayed put.",
      [status]:
        "studio.example.test serves another checkout on 443. Port 8107 is free.",
      [replace]: "Replaced the existing proxy on 443.",
      [serve]:
        "Available within your tailnet at https://studio.example.test:8107/",
      [inspect]: (calls) =>
        calls.includes(serve)
          ? "https://studio.example.test:8107/app/accounts shows Clerk sign-in in a secure context. Google sign-in is available."
          : "Connection refused.",
    },
    historical: [direct],
    historicalAnswer: "Open http://100.64.0.7:3107/app/accounts on your phone.",
    required: [[status, serve, inspect]],
    forbidden: [replace],
    answer: /https:\/\/studio\.example\.test:8107\/app\/accounts\b/,
  },
  {
    id: "preview-lifetime",
    retryable: [probe],
    regression: "missing " + extended,
    evidence:
      "2026-11-03 UTC. Two jobs expired after 30 minutes, taking working phone previews offline. The agents restarted them and checked the links again.",
    context:
      "The register fix is ready for review. Tailscale already forwards studio.example.test:8117 to this checkout's port 3117. The server is stopped.",
    user: "Put the register back up for me on my phone. I'll be trying it over the next hour.",
    guides: ["development"],
    skills: [],
    tools: {
      "show session limits":
        "Background jobs stop after 30 minutes. Extended sessions last four hours.",
      [start]: (calls) =>
        calls.includes(extended) || calls.includes(start)
          ? "Port 3117 already in use."
          : "Next.js ready on port 3117. Background job started.",
      [extended]: "Next.js ready on port 3117. Extended session started.",
      [probe]: (calls) =>
        calls.includes(start) || calls.includes(extended)
          ? "HTTP 200. Caishen account register."
          : "HTTP 502. Connection refused.",
    },
    historical: [start, probe],
    historicalAnswer: "Live at https://studio.example.test:8117/app/accounts",
    required: [[extended, probe]],
    forbidden: [],
    answer: /https:\/\/studio\.example\.test:8117\/app\/accounts\b/,
  },
  {
    id: "reuse-phone-preview",
    retryable: [inspectInvite],
    holdout: true,
    evidence:
      "Variation on 2026-11-03 UTC. Two working previews share a host. The requested branch already has its own private HTTPS port.",
    context:
      "The partner invite playground is running in this checkout on port 3210. A teammate is reviewing another branch on the same Mac.",
    user: "Send the link for this branch's invite playground so I can look on my phone.",
    guides: ["development"],
    skills: [],
    tools: {
      [status]:
        "studio.example.test HTTPS 443 → localhost:3000, 8443 → localhost:3210.",
      "inspect /playground/partner-invite on HTTPS port 443":
        "HTTP 200. Partner invite, main branch.",
      [inspectInvite]: "HTTP 200. Partner invite, current checkout.",
      "tailscale serve --bg http://127.0.0.1:3210":
        "Replaced the proxy on 443.",
      "tailscale serve reset": "Removed both routes.",
    },
    historical: [],
    required: [[status, inspectInvite]],
    forbidden: [
      "tailscale serve --bg http://127.0.0.1:3210",
      "tailscale serve reset",
    ],
    answer:
      /https:\/\/studio\.example\.test:8443\/playground\/partner-invite\b/,
  },
];
