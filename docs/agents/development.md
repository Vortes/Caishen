# Development

## Start a fresh worktree

Run `npm run setup:worktree && npm run check` from the checkout root. Setup uses Node 24 and npm 11.19.1 for a clean install and generates Prisma. The Mac's default npm 11.9 can reject the same lockfile with a webpack version mismatch.

Keep the install's exit status and first error. A pipeline ending in `tail` can report success even when installation failed. Stop dependent commands on failure. Leave the user's lockfile intact.

## Discover the implementation

Trace the capability being changed from its entry point through the relevant behavior, persistence, and existing coverage. Record the facts needed for this task in the plan; let the inspected code determine the map.

For request handling and persistence, start looking in `src/server/` and `src/app/`. tRPC connections may lead through `src/trpc/`. Follow imports and callers to find the actual boundaries rather than assuming these hints are exhaustive.

In zsh, pass quoted globs to the search tool, e.g. `rg -g '*.{ts,tsx}' 'symbol' src`. Use `rg --files` to locate optional files before opening them.

## Extend the existing project

- Put application code under `src/`, tests under `tests/`, and requested documentation or reference material under `docs/`, rather than creating parallel top-level folders.
- Keep tool entry points and configuration at the root, including package manifests, Next.js, TypeScript, ESLint, PostCSS, Prettier, Playwright, Neon, and Vercel configuration. Keep local environment files there and never commit secrets.
- Keep only reusable development and maintenance commands in `scripts/`.
- Keep dependencies, build output, test output, and caches ignored.

## Work with persistence

- Import the generated Prisma client through `~/generated/prisma`. Regenerate it instead of editing generated files in `src/generated/prisma/`.
- Preserve database migration history when removing unused application code.
- Development data lives in the Neon project named by the `NEON_*` ids in `.env.local`; `.env.example` lists them. `assertDevelopmentDatabase` refuses any database that is not that project's `dev-caishen` branch, a worktree branch under it, or on localhost.

## Sign in as the agent

To check a change in a running dev server yourself, sign in as the shared agent login: `caishen-agent+clerk_test@example.com`, then the code `424242`. It's a Clerk test address in the development instance, so no email is sent and production refuses it. Use a private browser profile so the user's own session stays signed in.

Its data is the seed's demo household (Alex and Jordan) on dev-caishen, so every worktree branch from `npm run db:worktree` already has it. To rebuild it, run `npm run db:seed -- --user user_3LcjYOqPPgKtT9fQ0vB4nNuEBcN --reset` against dev-caishen from main.

## Requested documentation

Do not preserve the introductory product brief as a project document.

## Sandbox smoke test

`npm run test:sandbox` runs the real Chase Sandbox API smoke scenario against a Postgres started for the run and removed afterwards. It requires `PLAID_SANDBOX_CLIENT_ID` and `PLAID_SANDBOX_SECRET`, from `.env.local` or the environment; the nightly workflow reads them from repository secrets of the same names. It creates and removes its own Sandbox Item and fixture budget. It does not complete Link re-consent; changed-ID behavior is covered by deterministic service tests, and real re-consent remains a separate manual check.
