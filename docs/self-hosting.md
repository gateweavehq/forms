# Self-hosting

Gateweave Forms runs on your own Cloudflare account as one Worker with one D1 database. This
page covers what a deployment needs beyond the code: its settings, the order of a deploy, and
the rules to set at Cloudflare's edge, which the repository cannot set for you. What the
deployment stores, and what deleting does, is in [data.md](data.md).

## Settings

| Name                      | What it does                                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`      | Required secret. Signs the sessions of the people who run forms                                                   |
| `BETTER_AUTH_URL`         | Optional. The app's own URL, which requests that change something must match. Machine keys need it                |
| `SIGN_UP_ALLOW`           | Optional. Who may make an account: whole addresses, comma-separated                                               |
| `FORMS_EXAMPLES`          | Never on a deployment. `"1"` serves the made-up forms in `examples/`                                              |
| `FORMS_DEMO`              | Never for self-hosting. `"1"` is Gateweave's public demo switch                                                   |
| `FORMS_PRIVATE_ENTRY`     | Optional. `"1"` lets owners switch an open form to private entry                                                  |
| `FORMS_RESPONDENT_ORIGIN` | Optional. A distinct Forms origin for registered product embeds. Requires `BETTER_AUTH_URL` for the owner origin. |
| `TURNSTILE_SITE_KEY`      | Public key of the demo's Turnstile widget                                                                         |
| `TURNSTILE_SECRET_KEY`    | Secret key for the same Turnstile widget                                                                          |
| `TURNSTILE_HOSTNAME`      | Hostname where the demo's Turnstile token must have been issued                                                   |

Set `BETTER_AUTH_URL` and `SIGN_UP_ALLOW` on anything that is reachable from outside. Without
`SIGN_UP_ALLOW`, anyone who reaches the server can make an account and bring forms in. No email
is sent yet, so a listed address belongs to whoever signs up with it first: sign up straight
after listing yours. The README says more about both.

## Deploying

### What has been verified

Nothing here has been run against a real Cloudflare account by the people who wrote it for a
self-hosted deployment. What has been run: the build, the check that refuses a build serving the
example forms, and the migrations against a local D1 database, all in this repository's checks.
Gateweave's own staging is deployed from this repository's staging scripts (the order below,
written for an environment). **Not verified:** `bun run deploy` itself on a fresh account (the
database's creation, the first secret, the migrations that follow), and the "Deploy to
Cloudflare" button: the repository is public, so it can be tried now. If a step fails for you,
the commands under "By hand" are the same steps one at a time.

### First deploy, step by step

You need a Cloudflare account, Node.js 26 and Bun 1.5.

1. **Get the code and install**: clone the repository, then `bun install`.
2. **Sign in to Cloudflare**: `bun run wrangler login`. In a script, set `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID` instead; the token needs permission to edit Workers and D1.
3. **Deploy**: `bun run deploy`. It
   builds, refuses a build that serves the example forms, applies the migrations and deploys.
   The first time, there is no database yet, so Wrangler creates `gateweave-forms` while it
   deploys and the migrations follow straight after; a Worker that does not exist yet also gets
   a random `BETTER_AUTH_SECRET`, which is never shown. Every later run applies the migrations
   first, so that the new code never meets an old schema.
4. **Set the rest**: in the Worker's settings in the dashboard, add `BETTER_AUTH_URL` (the
   address the Worker was deployed to) and `SIGN_UP_ALLOW` (your own address), then sign up
   straight away. `keep_vars` keeps what you set through later deploys.
5. **Optionally set the edge rules** below, which need a domain of your own and reduce what a
   flood costs; the Worker already limits use without them.

The top level of `wrangler.jsonc` is what this deploys. To deploy an environment of it, set
`CLOUDFLARE_ENV` first.

### By hand

1. **Build**: `bun run build`.
2. **Check the build**: `node apps/web/scripts/check-deploy.mjs apps/web/dist/server/wrangler.json`.
3. **Migrate the database**: `bun run wrangler d1 migrations apply DB --remote`. Before the
   deploy, so that the new code never runs against a database that lacks a column it reads.
   On the very first deploy the database does not exist yet: deploy first, then migrate.
4. **Deploy**: `bun run wrangler deploy`.

`bun run wrangler` runs the pinned Wrangler from the repository root, where `wrangler.jsonc` is.

### Gateweave's own environments

Gateweave's staging is deployed by `.github/workflows/deploy.yml` after every green build of
`main`. Demo deploys follow the same trigger once the repository variable `FORMS_DEMO_ENABLED`
is set to `1`. Each environment in `wrangler.jsonc` names its Worker, its
domain and its database's id, and the account id is the repository secret
`CLOUDFLARE_ACCOUNT_ID`. A fork has no credentials, so the workflow does nothing there. The
demo uses a separate database and an account-managed Turnstile widget. Its first deploy
may happen before the Turnstile secrets exist: `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`
are deliberately not required deploy secrets: the automatic first deploy has no Turnstile values
to write. Until they are set on the deployed Worker, Start fails closed with a 503 and no
response is created, and every later demo deploy stops before anything changes, naming the
missing secrets. Cloudflare's published test keys are for local development only: the deployed
demo refuses to answer on them, the deploy refuses any it can see in its own environment, and the
post-deploy smoke fails unless the live demo page serves a real site key. `BETTER_AUTH_SECRET` is
generated on that first deploy when the Worker is new, and later deploys refuse to replace a
Worker that does not have it.

A form cannot be opened for answers until its definition names who runs it (`controller`: a
name and a way to reach them), which a form's Settings page can fill in. A form that was
already open when a deployment got this rule stays open; it has to gain the line before it can
be opened again after closing.

**On updating to the version with `withdrawal`:** every form whose definition does not set it
gets `"until-closed"`. Finished responses on open forms become withdrawable by whoever holds
their address, although their first page did not say so and the dialog under "Options" said
"until you finish the form". If a study on your deployment must keep the old rule, give its
form a definition with `"withdrawal": "until-complete"` before or straight after updating.
That holds for responses begun from then on; those begun earlier keep `"until-closed"` until
the form is closed. [data.md](data.md) has the reasoning.

**After going back to a version before 0.3.0**, and while an update to it is still rolling out,
reload owner pages that are already open: the older version refuses their deletes and changes
with "This is not what this address takes".

**When someone deletes their account**, take their address off `SIGN_UP_ALLOW`. The app cannot
change a setting, and an address left on the list belongs to whoever signs up with it next.

### Enabling private entry

Apply the D1 migrations and deploy once with `FORMS_PRIVATE_ENTRY` unset. Check the deployed
setting because deploys preserve variables already set in the dashboard. Wait for this version to
serve all traffic and record it as a rollback target. It understands private links and protects
private revisions while the setting is off. Existing private forms can still take answers, and their owners can
rotate or revoke links. Rehearse activation and rollback in staging with a made-up form, including
anonymous entry refusal and a respondent opening their already-started response after rollback.

Set `FORMS_PRIVATE_ENTRY` to `1` on the deployment when ready to let owners switch open forms to
private entry. Roll back only to a version that enforces private entry and historical revision
privacy. [Worker rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
leaves D1 data in place, so older versions can expose private forms. The same setting can be unset
on a running version to stop further conversions while preserving existing private forms.

The Wrangler config disables [Version URLs](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/).
Check that any older Version URLs and aliases are unreachable before activation. They can serve an
older Worker against its configured database even after your main address runs newer code.

### Embedding a public form

Route a second, distinct origin to the same Worker and set `FORMS_RESPONDENT_ORIGIN` to that
origin and `BETTER_AUTH_URL` to the owner origin. Both values must be exact origins, with scheme,
host and optional port. Use HTTPS, with HTTP allowed on loopback for local development. A Worker
with an invalid configured origin pair refuses requests. A published definition opts in with
`embed.origin`, the exact product host origin, and `embed.context`, lists of public values for `product`,
`publicVersion`, `publicRoute` and `planCategory`. A form without both the respondent origin and
this registration has no embed entry. A registration equal to the respondent origin is refused.
To remove an origin split, detach the respondent hostname from the Worker before clearing
`FORMS_RESPONDENT_ORIGIN`.

The product serves `embed/loader.mjs` from its own build or a pinned self-hosted copy, after its
initial content. It mounts a compact entry, a direct public link and an iframe at
`<respondent-origin>/embed/<form-id>`. Pass `respondentOrigin` as `FORMS_RESPONDENT_ORIGIN` and
`publicOrigin` as `BETTER_AUTH_URL` to `mountFormsFeedback`. A product may also create an iframe with
`sandbox="allow-scripts allow-same-origin allow-forms"`. Forms enforces the same sandbox in its
CSP. The product host must permit the respondent origin in its own `frame-src`. The Forms page
names only the exact registered host in `frame-ancestors`; a foreign outer frame also blocks it.
The owner origin retains auth, `/forms`, `/account`, `/api/owner` and `/_serverFn`; the respondent
origin refuses those paths before routing and never sets an account cookie. API responses do not
grant CORS to the product host. The fallback link opens the public `/f/<id>` entry on the owner
origin with no fragment. Printable disclosures are available from that standalone form.

The iframe and loader exchange only version 1 `ready`, `context`, `size` and `close` messages,
checking both origin and source window. Forms accepts context only from values declared in the
published definition, fixes the first accepted set when Start is pressed and stores it with the
response. For hosts implementing the messages themselves, echo the ready message's `nonce` in
the context reply and reuse the same public values when returning from a disclosure. The loader
keeps those values at mount. The private return link is shown inside Forms and opens on the
owner origin. Forms does not dispatch feedback to a product in this release.

Before enabling embedding for a demo, register both hostnames on its Turnstile widget. Siteverify
must return the respondent hostname for a Start on the respondent origin. An ordinary demo
Start still expects `TURNSTILE_HOSTNAME`.

## Rate limits at Cloudflare's edge

Two addresses of the app can be called by anyone, with no secret: starting a response
(`POST /api/forms/<form>/responses`) and storing an answer a form keeps apart
(`POST /api/forms/<form>/detached`). Saving progress needs only a response's own secret, which is
free to mint. Signing in and signing up (`/api/auth/*`) take guesses.

The Worker limits these itself, through the Rate Limiting bindings in `wrangler.jsonc`:

- per form, 120 starts and 60 kept-apart answers a minute;
- per network and form, 60 starts and 30 kept-apart answers a minute, so that one sender cannot
  spend everyone else's allowance;
- per response, 240 saves a minute;
- per email address tried, ten tries a minute at signing in or up; per account, ten tries a
  minute at changing a password;
- per sender, thirty requests a minute to `/api/auth/*` that are not reads.

For the respondent counters the Worker reads `CF-Connecting-IP` only as the key of a counter,
never `X-Forwarded-For`. That address goes into no table or log; IPv6 is shortened to the /64
a provider usually gives one network. Sixty starts a minute leaves room for a class or an office behind
one address answering together. **A deployment is protected without edge rules.** Rules at
Cloudflare's edge are still worth setting because they stop a flood before it costs a Worker
invocation; they are cost protection, not what makes the sharing fair.

Set them in the Cloudflare dashboard as rate limiting rules, among the security rules of the
zone the Worker's domain is in. They belong to a zone, so the Worker needs a domain of your
own for them: a `workers.dev` address is not in a zone of yours. Two rules:

**1. Answering, per address**

| Field                        | Value                       |
| ---------------------------- | --------------------------- |
| When incoming requests match | the expression below        |
| With the same                | IP                          |
| Requests                     | 120                         |
| Period                       | 1 minute                    |
| Then                         | Block (a 429), for 1 minute |

```
starts_with(http.request.uri.path, "/api/forms/") and (ends_with(http.request.uri.path, "/responses") or ends_with(http.request.uri.path, "/detached"))
```

The form page also reads from `/api/forms/` (its entry and disclosure addresses), so the rule
names the two open addresses and leaves those reads out. A person starts a form once and sends
what is kept apart once. The Worker's own smaller counter is what shares the minute fairly; this
higher edge number only cuts off a flood before it costs invocations. A response's own addresses (`/api/responses/*`)
are deliberately not in the rule: they need the response's secret, and a long form sends an
answer every few seconds.

**2. Accounts, per address**

| Field                        | Value                                              |
| ---------------------------- | -------------------------------------------------- |
| When incoming requests match | `starts_with(http.request.uri.path, "/api/auth/")` |
| With the same                | IP                                                 |
| Requests                     | 60                                                 |
| Period                       | 1 minute                                           |
| Then                         | Block (a 429), for 1 minute                        |

This backs up the Worker's own count per sender, and stops a flood before it costs a request
to the Worker.

What your plan allows decides how close you can get to this:

- **Free**: one rule, a period of 10 seconds, a block of 10 seconds, and the expression may
  only look at the path. Use one rule for both paths
  (`(starts_with(http.request.uri.path, "/api/forms/") and (ends_with(http.request.uri.path, "/responses") or ends_with(http.request.uri.path, "/detached"))) or starts_with(http.request.uri.path, "/api/auth/")`)
  with, say, 20 requests in 10 seconds.
- **Pro**: two rules, periods up to a minute, blocks up to an hour: the two rules above as
  written.
- **Business** and up can also match on the method (add `http.request.method eq "POST"`), which
  keeps reads under `/api/auth/` out of the count.

These numbers are a starting point, not a measurement: watch the rule's events after a form
has had real traffic, and adjust. The app checks with Turnstile that a person starts a response
only in the public demo (`FORMS_DEMO`, with the `TURNSTILE_*` settings); a self-hosted
deployment already has the Worker counters; these rules only reduce what a flood costs.

Whatever you set there, Cloudflare keeps its own events for the rule, with the network
addresses it blocked. That is outside the app, and belongs in what you tell respondents if you
tell them what is recorded.

## Logs

`wrangler.jsonc` turns the Worker's invocation logs off, and the app's promise to store nothing
about who answered depends on that: an invocation log holds each request with its address and
what Cloudflare knows about where it came from. Keep it off, and do not add a Logpush job or a
tail consumer that records requests.

## Watching the cron

`GET /health/jobs` says whether the cron's steps still run. It is public, reads only, sets no
cookie and may be cached for a minute. With `FORMS_RESPONDENT_ORIGIN` set, ask the owner's
address.

```json
{ "ok": true, "jobs": [{ "name": "ended-sessions", "ageMinutes": 12, "state": "ok" }] }
```

The answer is 200 when every job is `ok` and 503 otherwise. A job is `failed` when its last run
failed, and `late` when that run is older than twice the cron's interval and 15 minutes: the
interval is a day, and an hour on the demo. A job with no run on record is `late`. The database
migration records each job as run when it is applied, so a new or upgraded deployment starts `ok`
and turns `late` if no cron follows. When the database cannot be read, the list is empty.

`ended-sessions` also reports `failed` when more than 10,000 ended sessions are waiting at one
run; the next run takes the rest.

The demo's `demo-retention` also reports `failed` when it reaches its bound of 10,000 responses
or kept-apart answers in one run.

## Deleting, and the database's history

Every deletion in the app removes rows from the database as it is now. D1 keeps 30 days of its
own history on the Workers Paid plan (7 on the free plan), from which you, and only you, can
restore the database as it was. [data.md](data.md) says what follows from that, and what to do
if you ever restore.
