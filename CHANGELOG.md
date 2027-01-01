# Changelog

Notable changes to Gateweave Forms, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **`GET /health/jobs` says whether the cron still runs**, for an outside monitor: each step's name,
  age and state, and nothing else.
- **A form's Settings lists its machine keys** and ends any one of them.

### Fixed

- **Results of a form with many answers read each answer once**, and the overview of a form no
  longer reads other forms' responses.
- **A step of the cron that fails no longer stops the others.**
- **A file can be picked again after it was changed**, and a file that is too large is named with
  its size and the 4 MB limit before anything is sent.
- **Creating a form again after a lost reply opens that form** instead of calling its id taken.
- **New response ids never begin with `-`**, so the CSV writes each id as it is.
- **The demo deletes old responses in parts**, so a backlog too large for one batch still shrinks.

### Upgrading from 0.2.2

- A second migration adds an index to `response`.
- One migration adds the table `cron_run`. There is no new variable, secret or binding. Going back
  to 0.2.2 loses nothing.
- `GET /health/jobs` answers 503 until the first cron after the upgrade.

## [0.2.2] - 2026-12-30

Shares near 0 and 100 per cent are shown truthfully, and the Tally import explains its errors.

### Fixed

- **A share says 100% only when everybody is counted, and 0% only when nobody is.** 199 of 200 now reads
  `>99%`, and a very small share reads `<1%`. (#82)
- **The Tally preview counts correctly in words**, such as "1 page" instead of "1 pages". (#82)

### Added

- **`bun run import:tally --help` prints how to use it.** An unknown option, a missing value or a file
  that cannot be read or written ends with a short explanation and exit code 2. (#83)

### Upgrading from 0.2.1

- There is no migration, and no new variable, secret or binding. Going back to 0.2.1 loses nothing.

## [0.2.1] - 2026-12-26

A form opens with less JavaScript, and Forms is installed with Bun.

### Upgrading from 0.2.0

- **Bun 1.5.0 replaces pnpm.** Install Bun, then use `bun install` and `bun run deploy` where you
  used `pnpm install` and `pnpm run deploy`. docs/self-hosting.md has every command. (#66)
- There is no migration, and no new variable, secret or binding. Going back to 0.2.0 loses nothing;
  that version installs with pnpm. The warning about going back past 0.2.0 still stands.
- Forms is built and tested with Node.js 26. (#73)
- `bun install` refuses a package version younger than 3 days. (#75)

### Changed

- **A form's first page loads 23 kB less JavaScript**, compressed: 128.5 kB instead of 151.4 kB.
  Input is checked with Valibot instead of zod, with the same rules and the same words. (#72)

## [0.2.0] - 2026-12-24

### Upgrading from 0.1.0

- **Thirteen D1 migrations**, `0008` to `0020`. `pnpm run deploy` applies them before the new
  Worker goes live, as before. They add tables, columns, indexes and triggers, and `0009` fills in
  the save marks of responses that are still open; nothing is dropped or renamed.
- **Version URLs are off** (`preview_urls: false`, in every environment), so an older version
  cannot answer against the same database. A deployment that relied on them loses them.
- **Do not roll back past 0.2.0 once a form uses private entry.** A rollback leaves D1 in place,
  and 0.1.0 knows nothing of private links: it would open such a form to anyone. docs/self-hosting.md
  says how to turn private entry on and which versions are safe to roll back to.
- **pnpm 12.28.0**, from 12.4.2.
- **Three new optional settings, all off by default**: `FORMS_PRIVATE_ENTRY`,
  `FORMS_RESPONDENT_ORIGIN` (which needs `BETTER_AUTH_URL`), and `GATEWEAVE_ENVIRONMENT`, set only
  by Gateweave's demo. Nothing changes until one is set.

### Added

- **Private links.** With `FORMS_PRIVATE_ENTRY` set to `"1"`, an owner can switch an open form to
  private entry: a response starts only from a link that carries its code. A code lasts seven days,
  and the owner can issue a new one or revoke it (#27).
- **Embeds in another product.** With a second origin in `FORMS_RESPONDENT_ORIGIN`, a published form
  that names its host (`embed.origin`) can be shown inside that product through `embed/loader.mjs`.
  Only that host may frame it, and the second origin serves no account pages (#28).
- **Read-only machine keys.** An owner can issue a key for one form, for code that reads its
  definition, its state and the responses CSV. It writes nothing, reads no other form and can be
  revoked at once (#49).
- **A frozen feedback copy, groundwork only.** A form with a reviewed feedback destination can offer
  the respondent a preview of an optional copy, which is frozen when they finish and removed if they
  withdraw first. Nothing sends it yet. docs/data.md lists the three new tables.

### Changed

- **The responses list is paged**: fifty at a time, newest first, with counts and medians worked out
  in D1. A widely shared form no longer runs the owner's results page out of memory.
- **Unsent answers survive a closed tab.** The page keeps answers the server has not confirmed in
  the browser's storage for that response and sends them on the next visit (#59).
- **A refusal to finish says why**, such as a required question left unanswered, instead of
  "Check your connection and try again" for every refusal (#60).
- Build assets with a fingerprint in their name are cached for a year; HTML and other files keep the
  short default.

### Fixed

- A save resent from another device, or after the page reloaded, is recognised and counted once,
  and an old save no longer overwrites a newer answer. The same holds for kept-apart answers.
- Finishing while a save is still arriving keeps the answers it reached and writes the timing once.
- Response timings agree however a response was completed, and skipped answers stay out of paged
  results.
- The `ws` advisory chain in the development tools is patched (#36).

### Gateweave's public demo

- The demo refuses Cloudflare's published Turnstile test keys, and a half-configured Turnstile
  setting is refused rather than ignored. An unset deployment mode counts as production (#25).

## [0.1.0] - 2026-11-29

The first public release.

### Added

- Form definitions, shared validation and flow, and an importer for Tally page data.
- Respondent cards that save answers as they are given, resume from a link, and let a person
  withdraw a response when the form allows it. Kept-apart answers are stored separately.
- Password accounts, owned forms, settings, results by definition, response views and CSV exports.
- A single Cloudflare Worker with D1, a staging deployment path, and CI and browser tests.
- A public demo of the made-up forms, with sign-up closed, a Turnstile check on Start and daily
  deletion of demo answers.

### Fixed

- Saved answers are checked against the definition a response started under. Answers closed by
  a later change are removed, and a resent save's active time is counted once.
- Failed database reads that can pass on retry are sent again. Failed queries keep bound values
  out of logs and error responses.
