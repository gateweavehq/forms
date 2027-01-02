# Conventions

## Where code goes

| Path                    | What lives there                                                            |
| ----------------------- | --------------------------------------------------------------------------- |
| `packages/schema`       | The definition (zod), its checks, rules, answers and flow. No server code   |
| `packages/tally-import` | Tally page data into a definition, with a report and a command line         |
| `packages/results`      | Results from responses: counts, medians, signals, filters, CSV. Pure        |
| `apps/web`              | The Worker: TanStack Start pages, Better Auth, the APIs, D1 through Drizzle |
| `examples/`             | Made-up forms, served at `/f/<id>` only where `FORMS_EXAMPLES` is `"1"`     |
| `wrangler.jsonc`        | The Worker's config, at the root as in the sibling repositories             |

## Code style

- TypeScript is strict, with `noUncheckedIndexedAccess`. Avoid `any` and non-null assertions.
- Biome formats: tabs, 100 columns, double quotes. Don't hand-format; run `bun run format`.
- Validate untrusted input at the boundary with zod. Inside, trust the types.
- Prefer `#private` fields, named exports and small modules. Default exports only where a
  framework requires them.
- Comments explain why, not what. Match the tone and density of the file you are editing.
- Generated files are not edited by hand: `routeTree.gen.ts`, `worker-configuration.d.ts` and
  everything under `apps/web/migrations/`, except a migration whose generated statements cannot
  run (`0001_definitions.sql` says why at its top). Keep the snapshot Drizzle Kit wrote.
- Dependencies are pinned to exact versions. Shared ones go in the `catalog:` under
  `workspaces` in the root `package.json`. `drizzle-orm` stays on 0.45, as in the sibling
  repositories, while 1.0 is a release candidate. Moving later is its own change: Wrangler reads
  1.0's folder per migration through `migrations_pattern`, but the names each D1 has recorded and
  the tests' migration loader would have to follow.
- `bunfig.toml` refuses a version younger than 3 days when Bun resolves a new one; a frozen
  install reuses what `bun.lock` holds, so review newly locked versions in the pull request.
  A fix for a known security hole does not wait: its package goes into
  `minimumReleaseAgeExcludes` with the GHSA or CVE id in a comment, until that version is 3 days old.
  Only `trustedDependencies` (esbuild, workerd) may run install scripts. `overrides` keep
  transitive dependencies on patched versions: undici 7.30.1 (GHSA-xjj6-f33q-929c and others;
  it only comes in through miniflare), esbuild 0.25.12 for the 0.18 that drizzle-kit brings
  through `@esbuild-kit/core-utils` (GHSA-67mh-4wv8-2f99; that path only calls `transform`),
  ws 8.23.4 and js-yaml 4.3.3.
- `bun run test` runs every suite with Vitest on Node, which the Worker tests need: miniflare's
  `dispatchFetch` uses an undici dispatcher that Bun's `fetch` ignores. `bun run test:bun` runs
  the pure suites (the three packages and the app's `unit` project) and the root's
  `scripts/*.test.mjs` under Bun as well.
- UI code copied into the repository must come from an MIT or Apache-2.0 source, with the source
  and its copyright notice in a comment at the top of the file. No UI code is copied in so far.
  `shared-parts.json` lists the parts in `apps/web/src/components/ui` and the script that checks
  them: a part that is not the same as its source says why under `differs`, and `bun run check`
  fails otherwise.

## Testing

- Test behaviour through public APIs, not internals.
- `packages/schema` and `packages/tally-import` have unit tests in `test/`. The importer's tests
  build their Tally page data with `test/tally-builder.ts` from a made-up form.
- `packages/results` is tested on eight made-up responses (`test/games.ts`) whose totals are
  written out beside them. Change a number there only with its working.
- `apps/web` has unit tests in `src/` and Worker tests in `test/`. The Worker tests build the app
  and run it in workerd through Miniflare, with a migrated D1 database and no network; see
  `test/forms-worker.ts`. To see what a failing database does, the unit tests in
  `src/server/db/` put a failure in front of a real local D1 (`faulty-d1.ts`: the next
  statement or the next batch is refused with words of the test's choosing, or the next batch
  is committed and then fails, as when its reply is lost), and the Worker
  tests rename a table for the length of one request (`test/query-failure.test.ts`).
- `apps/web/e2e` has the browser tests: Playwright drives Chromium against the production build,
  once at 390 by 844 with touch and once in a desk window. Every worker has a server and an empty
  local database of its own, on ports 4771, 4871 and so on (`e2e/own-servers.ts`), as many as the
  machine has cores and memory for, at most eight; `FORMS_E2E_WORKERS` sets another number, and
  `--workers` can only lower it. The first time, run
  `bun run --cwd apps/web playwright install chromium`. They are not part of
  `bun run verify`. Every test starts its own response. To run them in two checkouts at once, give
  each its own port with `FORMS_E2E_PORT` (4772 to 4779).
- CI (`.github/workflows/ci.yml`) runs `bun run verify` as the `check` job and the browser tests as
  the `e2e` job, on pull requests and on pushes to `main`. A change to docs alone runs only the
  lint.
- On Windows, keep the checkout in a short path. The local D1 database is a file deep under
  `apps/web/.wrangler`, and once its full path passes 260 characters Wrangler's migration fails
  with nothing but "internal error".
- Every bug fix gets a test that fails without the fix. Never weaken or skip a test to make a
  change pass.
