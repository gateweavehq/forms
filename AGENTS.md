# AGENTS.md

Gateweave Forms is an open-source tool for surveys and forms whose job is that people finish the
long ones. It runs as one Cloudflare Worker (`apps/web`) with D1, over three packages for the form
definition, the Tally importer and the results; there is no builder yet.

Read [docs/architecture.md](docs/architecture.md) before changing the definition, the flow, storage
or anything a respondent sees, and [docs/conventions.md](docs/conventions.md) before writing code.

## Commands

Node.js 26 (`.node-version`) and Bun 1.5. Run from the repository root.

| Command             | Purpose                                                      |
| ------------------- | ------------------------------------------------------------ |
| `bun install`       | Install dependencies                                         |
| `bun run dev:setup` | Create or migrate the local D1, write `.dev.vars`            |
| `bun run dev`       | Run on http://localhost:4770                                 |
| `bun run check`     | Lint and shared-copy check; `bun run format` fixes           |
| `bun run lint`      | Oxlint with types: promises nobody waits for                 |
| `bun run typecheck` | Type-check every package                                     |
| `bun run test`      | Unit, Worker and script tests                                |
| `bun run test:e2e`  | Build, then browser tests on port 4771                       |
| `bun run build`     | Production build                                             |
| `bun run verify`    | check, lint, typecheck, test, test:bun, build                |
| `bun run deploy`    | Build, check, migrate D1 and deploy (`docs/self-hosting.md`) |

One package: `bun run --cwd packages/schema test`. Run `bun run verify` and `bun run test:e2e`
before you consider a change done.

## Invariants

Breaking one breaks a study's data or a respondent's privacy, usually silently. The numbers are
used in the code. Read the full text in [docs/invariants.md](docs/invariants.md) before touching
what one covers.

1. The definition in `packages/schema` is the contract; ids, never wording, carry behaviour.
2. The server decides: every answer is checked there, and a save applies once.
3. A response's secret stays out of every address and log.
4. Nothing about the person is stored; invocation logs stay off.
5. A detached answer holds nothing that names its response. Never write "anonymous".
6. How the cards behave is evidence, not taste: no progress bar, dragging or timers.
7. Accessible by construction: real inputs, 44 px targets, no sideways scroll at 320 px.
8. Server code never reaches the browser bundle.
9. Other people's forms stay out of the repository.
10. Migrations are append-only and generated (`bun run --cwd apps/web db:generate`).
11. The app's strings are in `apps/web/src/lib/strings.ts`.
12. A response belongs to the definition it started under.
13. A form's results are its owner's alone; anyone else gets the same "not found".
14. Accounts and respondents do not meet.
15. A number comes with what it is out of.
16. An answer that was taken back is gone.
17. An id with answers under it cannot be taken, and builds with examples are not deployed.
18. Taking answers back is the server's decision, and leaves only a count.
19. A respondent is told who is asking and what is kept.
20. Deleting a form deletes everything under its id and retires the id.
21. A statement that depends on an earlier read asks again (`server/statements.ts`).
22. A statement's text holds no value; ask D1 only through `createDb`.

## How a change lands, ships and goes back

- Open a pull request against `main` and fill in the template; a maintainer merges it once the
  `check` and `e2e` jobs pass.
- A green CI run of a push to `main` deploys staging (`forms-staging.gateweave.com`), and the public
  demo where the repository turns it on. No workflow deploys a release elsewhere.
- A maintainer releases by adding the version to `CHANGELOG.md`, with how to upgrade.
- To go back, revert through a pull request. Deploys apply D1 migrations and a revert does not undo
  them, so old code must be able to run on the new schema.

## What waits for the owner

Merging, releasing, deploying, and changing a deployment's secrets, settings or legal texts. Do not
do these unless a maintainer asks.

## Traps

- Use `bun run test`, never `bun test`: the Worker tests need Node, because miniflare's
  `dispatchFetch` uses a dispatcher that Bun's `fetch` ignores.
- Never deploy your own build with `wrangler deploy`: the deploy scripts run
  `apps/web/scripts/check-deploy.mjs`, which stops a build that serves the examples.
- Bindings are not inherited between Wrangler environments: add one at the top level and in every
  environment of `wrangler.jsonc`.
- A new secret goes into `.dev.vars.example` with a placeholder and into `secrets.required`.
  Never commit `.dev.vars` or print it.
- Files listed in `shared-parts.json` are copies: `check` fails when one differs from its source
  without a reason under `differs`.
- A dependency version must be 3 days old, and a frozen install does not check that.
- Ports 4770 to 4779 are this product's; 4700 to 4769 belong to its siblings.

## How we build

- Make the smallest change that fixes the cause. Every bug fix gets a test that fails without it;
  never weaken or skip a test.
- For anything a respondent sees, run the browser tests and look at the page at 390 and at 320
  pixels wide.
- [Conventional Commits](https://www.conventionalcommits.org), with the reason in the body.
- Commits, pull requests and comments carry no AI attribution: no `Co-authored-by` trailer naming
  an AI and no "Generated with" line. No session link either, in these or in release notes.
