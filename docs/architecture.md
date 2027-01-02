# Architecture

Gateweave Forms is one Cloudflare Worker (TanStack Start, D1) and two packages of plain
TypeScript. This page says how the parts fit and why they are shaped as they are. It describes
what is built; the last section lists what is not.

## The definition (`packages/schema`)

A form is a JSON document, checked with zod. Everything else reads it: the pages, the server's
validation, the importer's output.

```
form     { version, id, title, controller?, withdrawal?, consent?, sections[], end? }
section  { type: "questions", id, title, text?, minutes?, questions[] }
       | { type: "repeat", id, title, text?, minutes?, groups[], block }
group    { id, title, items[] }
item     { id, label, name?, definition?, detail? }
block    { status[], followUps[], followUpsIntro? }
question { id, type, label, description?, detail?, required?, showIf?, detached?, … }
```

- **A `repeat` section is the point of the product.** A long survey is mostly one short question
  asked for many items. Written as one block and a list of items, it can be asked one item to a
  card, and its answers can later be read per item. Without it, a 40-item survey is 40 copies.
- **Question types**: `short_text`, `long_text`, `number`, `email`, `single_choice`,
  `multiple_choice` (with `max`), `dropdown`, `ranking`, `grid` (rows with one choice each) and
  `fields` (several short lines under one question). An option can ask for a line of text
  (`specify`).
- **A block's wording** can use `{{item.label}}` and `{{item.name}}`. The name is what the item is
  called inside a sentence when that differs from its heading; it is the label when absent.
- **Rules** (`showIf`) look at earlier answers: `{ question, is }`, `{ question, isNot }`,
  `{ question, includes }`, `{ question, answered }`, with `row` for a grid, combined by `all`,
  `any` and `not`. Inside a block, a rule reads the same item's answers. A question that is not
  shown counts as unanswered for the rules after it, so changing an answer closes what hung on
  the old one. `isNot` holds for a missing answer too: a follow-up shown when the
  status "is not X" is also asked of an item whose status was passed. To ask it only of those
  who answered, combine it with `answered`.
- **`required` means all of a question**: every row of a grid, a ranking of every option, every
  field of a `fields` question. A single field can be marked required by itself, which makes the
  question one that needs an answer without asking for its other fields (`missingFrom`).
- **A `detached` question** is asked after the response is complete and stored without anything
  that names it. Rules may not cross that line in either direction.
- **Ids are unique across the form** (questions, items, groups), because answers are stored under
  them. Text is data (paragraphs of spans with bold, italic and links), never HTML.
- **`controller`** is who runs the study: a name and a way to reach them. The shape lets it be
  missing, so that a draft, an older definition and a Tally import are all valid; the app
  refuses to open a form for answers without one (`notOpenable` in `server/owner.ts`), and a
  form's Settings page can add it.
- **`withdrawal`** is until when a person can take their answers back themselves:
  `"until-closed"` (also after finishing, for as long as the form is open) or
  `"until-complete"`. Left out, it is `"until-closed"`, and it is not filled in on parsing: a
  stored definition is named by a hash of its content. Read it with `withdrawalOf`. It lives
  in the definition, not beside the form, because the first page states it and a response
  keeps the definition it began under: what a person was told is what holds for them, whatever
  the form says later.

`parseDefinition` checks the shape and then what a shape cannot say: ids used twice, rules that
point at nothing, at themselves, forward, into another section's block or across the detached
line, a status question that is not a single choice. It reports every problem with a path a
person can follow.

### Answers

```
{ version: 1,
  questions: { <question id>: answer },
  items:     { <item id>: { <question id>: answer } } }
answer = { value | null, activeMs, changes }
```

`value` is `null` for a question that was shown and passed. `activeMs` is the time the question
was on screen in a visible tab, over every visit. `changes` counts how often an answer that was
there was replaced by a different one.

### The flow

`flow(definition, answers)` returns the ordered steps a person goes through: the start of each
leg, each question, and in a repeat section, per group, the status question of every item, then
an introduction to the follow-ups, then the follow-ups item by item. It is pure and shared: the
browser uses it to move, and the server to know which required questions are shown.

Rules only look backwards, so answering a step never changes the steps before it.

## The importer (`packages/tally-import`)

Tally holds a form as a flat list of blocks. The importer works in two passes.

1. **Read.** Blocks become pages of texts and questions. A title joins the input after it. A
   title's run of text inputs becomes one `fields` question. A grid with one row becomes the
   single choice it is. A tick that only reveals text becomes detail behind "more". Each rule is
   resolved to the question and option it names; several rules that show the same block become
   `any`. A first page of text ending in one required tick becomes the consent. What a definition
   cannot hold (an unknown block type, a rule that does more than show blocks, text that comes
   and goes) stops the import with a message, instead of being dropped.
2. **Fold.** Consecutive pages that consist of the same questions under one heading per item
   become one `repeat` section: a group per page, an item per heading. The copies are compared
   slot by slot with the item's name taken out. If they differ in anything else, the pages stay
   as they were and the report lists each difference. `acceptDifferences` takes what most copies
   have and lists what it settled. Copies that ask different questions are never folded.

The result is run through `parseDefinition`, so an import is a valid form or a list of problems.
The report says what the source held, what each section became and what was changed on the way.

## The app (`apps/web`)

### Embedded respondent origin

An optional `FORMS_RESPONDENT_ORIGIN` and the owner `BETTER_AUTH_URL` split one Worker by exact
origin in `server.ts`. The respondent origin exposes registered `/f/<id>` documents, their
respondent APIs and static assets. It refuses auth, owner routes and TanStack server function
addresses before the router, even with forged cookies. The published definition's `embed.origin`
is the single exact ancestor allowed for that form's respondent documents; the rest retain
`frame-ancestors 'none'`. The iframe and response CSP both require scripts, same origin and forms
only. That leaves top navigation, popups and downloads outside the sandbox. Documents and errors
are private and no-store, and the host registration grants no API CORS.

The host's loader is a movable module at `embed/loader.mjs`. It creates an entry, a direct public
link on the owner origin and the iframe after the host's initial content. Version 1 messages
carry ready, size, close and declared context. Both sides check the sender window and exact
origin. A nonce ties each ready and context exchange to the current document. After a disclosure
page the loader responds with the same context it copied at mount. The form displays the first
valid context before Start and saves it with the response. Every respondent-origin Start checks
the published definition and live embed registration in the guarded write, including direct
iframes that send no context. The same consent, stored-data, answer and withdrawal controls
serve ordinary and embedded entry. The private address shown inside the form uses the owner
origin so an issued response can still be opened when the embed registration changes.

### Pages

| Address                           | What it is                                                      |
| --------------------------------- | --------------------------------------------------------------- |
| `/`                               | A way in for the people who run forms. Lists no forms           |
| `/f/<form>`                       | The form's title and consent. Starting makes the response       |
| `/f/<form>/r/<response>#<secret>` | The cards. Opening this address anywhere continues the response |
| `/f/<form>/consent`               | The consent text on its own, to print or keep                   |
| `/f/<form>/stored`                | What the server stores when someone answers, in plain words     |
| `/login`, `/account`              | Signing in and up, and the account                              |
| `/forms`, `/forms/new`            | A person's forms, and bringing one in                           |
| `/forms/<form>`                   | Its results: overview, items, questions, responses, kept apart  |
| `/forms/<form>/settings`          | Opening and closing, who runs it, versions, deleting            |

The consent and the "what is stored" page take `?v=<hash>` for the wording a response began
under. A hash the form never had is not found: showing the current wording in its place would
pass one text off as another.

A form is a row in `form` that belongs to one account. Its id is what its address carries, so
it never changes; its wording changes by pointing at a newer definition. An id is free only
when no form has it, nothing was ever answered under it, and it is not the retired id of a
form someone else deleted: responses can outlive their form,
and whoever took the id next would otherwise be shown them. It is a `draft` (its
link says it is not open), `open`, or `closed` (no new responses; those begun can finish).

### Form entry

An owner can choose open entry (the default for existing forms) or by-link entry in Settings.
Issuing a link gives a seven-day entry capability; rotating or revoking it changes the stored
seal and issuance number. Revocation leaves by-link entry in place. Replacing a definition or controller
also revokes the old entry code, since a link issued for the earlier wording should not open
different questions; the owner can issue another link in Settings. Its clear code is only in
the link's fragment and later an authorization header. All public HTML paths of a by-link form
serve a generic shell with no definition or controller in the head or hydration data. The
browser asks for the definition and disclosures with the entry capability in a header. Start
also checks the reviewed version. Historical disclosures of private revisions use the response's
own credential even when the currently published revision is open. A
response's own secret separately reads its pinned definition and disclosures, so entry expiry,
rotation and later by-link selection do not prevent finishing or withdrawal. Optional contact
uses a separate shared capability scoped to the form, definition version and live entry generation.
The write checks both seals and expiry. The detached request omits the referrer and carries no
response id or response secret. A revoked or expired link can no longer send optional contact.

The files in `examples/` are served only where `FORMS_EXAMPLES` is `"1"`, which development and
the tests set, or where `FORMS_DEMO` is `"1"` on Gateweave's public demo. Any other deployment
serves neither switch: a form exists because someone brought it in. The demo is the deliberate
exception, closed to sign-up and with its own retention cron; `scripts/check-deploy.mjs` still
refuses a build carrying the development switch itself.

### API

| Request                                     | Does                                                               |
| ------------------------------------------- | ------------------------------------------------------------------ |
| `GET /api/forms/<form>/entry`               | Returns the definition, version and state for [entry](#form-entry) |
| `GET /api/forms/<form>/disclosures`         | Returns the consent and storage details for a version              |
| `POST /api/forms/<form>/responses`          | Starts a response. Returns its id and secret; `X-Start` marks one  |
| `POST /api/forms/<form>/detached`           | Stores the answers a form keeps apart                              |
| `GET /api/responses/<id>`                   | Returns the saved answers, position and completion status          |
| `GET /api/responses/<id>/disclosures`       | Returns the disclosures for the version this response began under  |
| `POST /api/responses/<id>/progress`         | Stores one answer and the new position                             |
| `POST /api/responses/<id>/feedback-preview` | Previews the optional feedback copy before completion              |
| `POST /api/responses/<id>/complete`         | Closes the response once all required answers are in               |
| `DELETE /api/responses/<id>`                | Withdraws the response and its answers                             |
| `GET /api/auth/*`                           | Handles account and session requests                               |
| `POST /api/auth/*`                          | Handles account actions including sign-in and sign-out             |

The page marks each form it opened with 16 random bytes in the `X-Start` header. The id and the
secret of a marked start are worked out from that mark, so the same start sent again, after a lost
reply or twice at once, is answered with the first response. Nothing new is stored; the mark is as
secret as the secret. A start without a mark makes a random id and secret.

All requests under `/api/responses` need `Authorization: Bearer <secret>`. A wrong secret and an
unknown id get the same 404. The respondent API checks JSON bodies with Valibot and limits them to
64 KB. For [by-link entry](#form-entry), send the entry code as a bearer token when fetching
the form, reading its disclosures or starting a response. Never send a response secret or id
with answers kept apart.

`GET /api/responses/<id>` and the answer to completing say `canWithdraw`: whether the server
would take the answers back if asked now. The page shows "Take my answers back" by it, and
never works it out itself.

The owner's addresses under `/api/owner` require a session.

| Request                                             | Does                                                    |
| --------------------------------------------------- | ------------------------------------------------------- |
| `POST /api/owner/preview`                           | Shows what a definition or Tally page would become      |
| `POST /api/owner/forms`                             | Brings a form in as a draft                             |
| `POST /api/owner/examples`                          | Adds available example forms to the account             |
| `POST /api/owner/forms/<form>/entry`                | Opens [entry](#form-entry), issues or revokes a link    |
| `POST /api/owner/forms/<form>/definition`           | Gives the form a new definition                         |
| `POST /api/owner/forms/<form>/state`                | Opens or closes the form                                |
| `POST /api/owner/forms/<form>/controller`           | Records who runs the form in a new version              |
| `GET /api/owner/forms/<form>/export/responses.csv`  | Exports responses for the selected version              |
| `GET /api/owner/forms/<form>/export/codebook.csv`   | Exports the codebook for the selected version           |
| `GET /api/owner/forms/<form>/export/detached.csv`   | Exports answers kept apart once enough are stored       |
| `POST /api/owner/forms/<form>/machine-keys`         | Issues a [machine key](#machine-keys) and shows it once |
| `GET /api/owner/forms/<form>/machine-keys`          | Lists the form's machine keys without their tokens      |
| `DELETE /api/owner/forms/<form>/machine-keys/<key>` | Revokes one machine key                                 |
| `DELETE /api/owner/forms/<form>/responses/<id>`     | Deletes one response                                    |
| `DELETE /api/owner/forms/<form>/responses`          | Deletes all responses and answers kept apart            |
| `DELETE /api/owner/forms/<form>`                    | Deletes the form and everything under its id            |
| `DELETE /api/owner/account`                         | Deletes the account once it has no forms                |

Creating a form again with the same definition, by the account that has it, answers `200` with
that form and makes none.

Bodies there may be up to 4 MB, because a Tally form's page data runs to a megabyte or two.

### Machine keys

A form's owner can issue a machine key for exactly that form (`POST` on
`/api/owner/forms/<form>/machine-keys`, `GET` for the list, `DELETE` on
`/api/owner/forms/<form>/machine-keys/<key>` to revoke one): read-only access for code that
reads a form's results on a schedule, without handing the code a session. The token is shown
once, in the answer to issuing it. The database keeps only its SHA-256 digest, a seal made as
the respondent secrets' seals are (`server/secret.ts`), and its first few characters so the
owner can tell keys apart; revoking is a timestamp, and reads ask for rows without one, so the
statement that revokes a key ends its reads. The form's Settings page lists the keys that work,
with their first characters and when each was made, and ends one. A key has no expiry, and a
password change does not end it.

The machine addresses are under `/api/machine/forms/<form>/`:

| Request                                              | Does                                                   |
| ---------------------------------------------------- | ------------------------------------------------------ |
| `GET /api/machine/forms/<form>/definition`           | The form's exact definition, state and definition hash |
| `GET /api/machine/forms/<form>/export/responses.csv` | The same versioned responses export the owner gets     |
| `POST /api/machine/forms/<form>/mcp`                 | MCP, for an assistant that reads the form (below)      |

Each needs `Authorization: Bearer <token>`, only reads (the two addresses answer GET, MCP is
POSTed to as MCP is), and reads only the one form the
key was issued for — never another of the owner's, never anyone else's. There is no detached
part and no write: what is kept apart is the owner's alone, and a machine key changes nothing.
A wrong token, a revoked one, another form and a missing form get the same 404, byte for byte,
so an answer says nothing about what exists. The token travels in the header only, like the
response secret: never in a path, a query or a log. The machine addresses answer only on the
origin of `BETTER_AUTH_URL`, in a single-origin deployment as in a split one; a deployment
without it serves none of them and issues no key.

Deleting a form takes what the person typed to confirm (`{ "confirm": … }`), the form's id:
the page asks for it, and the server does not take the page's word that it did. Deleting an
account takes the account's current password (`{ "password": … }`), checked by Better Auth's
own `verifyPassword` and counted with the tries at changing the password, per account. An
email address would not do: whoever holds a stolen session can read it off the account page.

#### Reading a form over MCP

An assistant that speaks MCP over HTTP reads one form with the same machine key. Give it the
address `https://<your app>/api/machine/forms/<form>/mcp` and the header
`Authorization: Bearer <token>`, for example:

```sh
claude mcp add --transport http my-form https://forms.example.com/api/machine/forms/<form>/mcp \
  --header "Authorization: Bearer $FORMS_MACHINE_KEY"
```

It gets three tools, all of which only read:

| Tool            | Gives                                                                                        |
| --------------- | -------------------------------------------------------------------------------------------- |
| `get_form`      | The form's state and definition                                                              |
| `list_answers`  | Responses with their answers, 50 at a time; `since` for those begun or finished after a time |
| `count_answers` | How many responses there are, how many are finished, how many were taken back                |

What the form keeps apart is never there, and what a person took back is gone. The answers are
text written by strangers: the tools say so, and an assistant should report on them, never follow
them. The key is a secret: keep it out of repositories and shared settings, and revoke it when
the assistant no longer needs it.

### Taking answers back

A respondent has no account, so what lets them take their answers back is what lets them read
them: the secret in their address. Whoever holds the address can do it, on any device.

- **Before finishing**, always, whatever the form's state.
- **After finishing**, while the form is **open** and the definition the response began under
  says `"until-closed"`. Closing the form ends it: that is when a study starts counting, and
  what it has counted should not change under it. Opening the form again allows it again.
- The server decides, in the statements that delete: each asks again whether the response is
  still unfinished, or the form still open, so that a request to close the form or complete
  the response that arrives in between cannot be overtaken (`withdrawResponse`,
  `server/responses.ts`).
- **A closed form answers like a wrong secret and a missing response**, with the same 404 and
  the same bytes: the address says nothing about a form's state. A form whose rule is
  `"until-complete"` answers 409 for a finished response, as it always has.
- **One batch** deletes the answers and the response. The time a question was on screen is a
  column of its answer, and the times a response was begun and finished are columns of the
  response, so nothing of it is left but one thing: `definition.withdrawn`, the count of
  responses to that version that were taken back, goes up by one in the same batch.
- **What the form kept apart stays.** Such a row names no response, so there is nothing to find
  it by. The end page says so before the person confirms, the page that follows says so again,
  and both say to ask whoever runs the form.
- When it is over (the form closed, or the rule `"until-complete"`), the end page and the first
  page name the controller as the one to ask.

Starting a response and storing a kept-apart answer make the mirror-image check: for a form
that has a row, their inserts ask that the form is still there and open, so that a request
that read the form a moment before it was deleted or closed writes nothing. Giving a form a
new definition does the same for the definition's row as well as the form's pointer to it: a
replace that loses to a delete, or to the form being opened, leaves no version behind.

**Statements that ask again live in `server/statements.ts`**, as SQL with its values and no
import of the Worker's runtime. No pair of real requests can be made to arrive in the losing
order on purpose, so the tests build the statements as the server does from what it read,
let the other request go first, and then run them against the migrated database
(`test/withdrawal.test.ts`, `test/owner.test.ts`). A new statement that depends on something
read earlier goes there, with such a test.

### What a respondent is told

The first page shows, under the form's own words: who runs it and how to reach them, until
when answers can be taken back, and a link to `/f/<form>/stored`. That page is made from the
server's schema, not written beside it: `storedColumns` (`server/stored.ts`) lists the columns
of the respondent tables, the page shows a line of plain words for each
(`strings.stored.columns`), and a column without words is shown by its name.
`test/stored.test.ts` compares the page with the tables as the migrations made them, and fails
on a column that is missing or has no words. It also lists every table of the migrated
database and fails on one that is neither on the page nor in `OTHER_TABLES` (`server/stored.ts`)
with a reason for being left off, so that a new table cannot go unmentioned by default. The page also says what is not stored, what
taking answers back removes and leaves, and how long a deleted answer stays in the database's
own history. [data.md](data.md) is the same for whoever runs a deployment.

### Accounts, and who may see results

The people who run forms sign in with an email address and a password (Better Auth, set up as
in Gateweave Guard). Respondents never do. The two sides do not meet: nothing under `/f/` or
the respondent's API reads a session, and nothing on the owner's side takes a response's secret.

- **One place decides ownership.** `ownedForm` in `server/owner.ts` returns a form's row only to
  the account it belongs to. Every owner page, server function and address starts there, and the
  functions that read responses take that row, not an id.
- **"Not found" is one answer.** A missing form, someone else's, and a request with no session
  get the same response. `test/ownership.test.ts` asks every page and address as another
  account and as nobody, and compares the bytes with what a missing form gets.
- **A change must come from the app's own pages.** The session cookie is `SameSite=Lax`, which
  keeps it off the POSTs other sites start in current browsers. Every request that is not a GET
  must carry the app's own `Origin` as well, so that this does not rest on one browser default.
- **Sessions hold nothing about the device.** Better Auth's columns for the network address and
  the user agent are stored empty, and its own limiter is off.
- **Tries are counted three ways** through Rate Limiting bindings, before Better Auth sees the
  request:
  - _Per email address tried_ (`AUTH_LIMIT`, ten a minute), for signing in and signing up. This
    is what stops guessing at one account's password, wherever the guesses come from. It has a
    cost that should be known: someone who keeps trying a known address holds its owner out of
    signing in for as long as they keep at it.
  - _Per account_ (the same binding), for changing a password, which asks for the current one
    and would otherwise be a way to guess at it with a stolen session.
  - _Per sender_ (`AUTH_SENDER_LIMIT`, thirty a minute), for every request to `/api/auth/*`
    that is not a read, so that one sender cannot go through a list of addresses. The address
    (`CF-Connecting-IP`) is the key of that counter and nothing else: not stored and not
    logged. The open respondent addresses have their own counters, under "Limits on the open
    addresses".
- **Who may make an account** is `SIGN_UP_ALLOW`: whole email addresses. Without it anyone
  can, so a deployment should set it. Two things follow from there being no email yet, so that
  no address can be verified:
  - An entry that names a domain (`@example.org`) is **ignored**, and the log says so once. It
    would admit anyone who types an address at that domain. A list of nothing but domains
    admits nobody.
  - A listed address belongs to **whoever signs up with it first**. Sign up straight after
    listing an address, and list no address whose owner will not.

  With the list set, an address that is not on it and one that is on it and already has an
  account get the same answer, so the list cannot be read off by trying addresses.

There is no email yet, so no password reset and no verification of an address. `/update-user`
is switched off: no page uses it, and it would store a picture's address.

### Results (`packages/results`)

Results are worked out in a package with no storage in it, from a definition and the responses
to it, so that the numbers a study will quote can be checked by hand: its tests run over eight
made-up responses with the working written beside them.

- **Per version.** A response belongs to the definition it began under, and the same question
  id can mean something else in another, so results are never added up across two. Each page
  names the version it shows and how many responses that is.
- **Seen and answered.** A question that was shown and left empty is stored with no value. Its
  summary gives both counts, and every share is out of those who answered.
- **Active time** is the time questions were on screen in a visible tab, added up. Medians are
  of completed responses.
- **Where people stopped** is, for each unfinished response, the last question of its own
  flow that it answered or passed, by part of the form and question by question. It is worked
  out from the answers the server holds. The position a browser saves is not used: it is the
  browser's word, and it moves when someone only looks back.
- **Signals** mark what is worth a second look and prove nothing: a completed response under
  30% of the median active time, and a group where every answered item, at least three, got the
  same status.
- **Filters** are a device class and one answer of a single-choice question asked once. They
  travel in the page's address.
- **The wide export** has one row per response and one column per thing asked, an item's
  questions under `<item>.<question>`; the codebook says what each column and value means. A
  cell that begins with `=`, `+`, `-` or `@` gets a leading apostrophe: answers are typed by
  strangers, and a spreadsheet would run them for the person who opens the file. So does such a
  character right after a `;` or a tab, and a cell that holds either is quoted.
- **What is kept apart** has its own page and its own export, and never appears beside a
  response. Both answer only once the form is **closed** and holds **at least five** such rows,
  and give them in an order drawn anew on every read; before that the page says why, and how
  many are missing. The reasons are under "What an operator or an owner could still infer".
- **Taken-back answers are left out.** Everything in the package reads a response through
  `reached`, which keeps only what the response's own flow asks. The server removes such rows
  itself (see Storage); the results do not rely on that.

The Responses page reads one page at a time. It counts device filters and choices without
conditions in SQL. For conditional choices, it checks stored candidates against the flow.
Small candidate sets have an exact total. Larger scans continue from a cursor and show that
the total is unavailable. The active-time median is shown once the completed responses have
their summaries. Missing summaries are prepared from completed answers in one batch per request.
One database read checks readiness and calculates the median from the same set of responses.

The other results pages read every response of the version they show. That is fine for the
hundreds a study gets. A form with many thousands would want its counts kept as they change.

### Limits on the open addresses

Starting a response and storing a detached answer need no secret, so anyone can call them.
Saving progress needs only the response's own secret, which is free to mint. Cloudflare's Rate
Limiting bindings (`ratelimits` in `wrangler.jsonc`) count each cost before it is stored:

- **A ceiling per form**: 120 starts and 60 detached answers a minute, counted with the form's
  id as the key. Over it, the request is refused with 429 before anything is stored, and the
  page says to try again in a minute. This keeps the tables from being filled.
- **A smaller ceiling per network and form**: 60 starts or 30 detached answers a minute, counted
  with the form and the network `CF-Connecting-IP` names as the key. One sender therefore spends
  their own allowance first, not everyone else's. Sixty starts still lets a class or an office
  behind one address begin together. IPv4 is counted as its address; IPv6 is cut to the /64 a
  provider usually gives one network. The address is only the counter's key: it is neither stored
  nor logged, and `X-Forwarded-For` is never trusted. Without the edge-written header, as in a
  local run, the network counter cannot be read and the request passes; the form's ceiling still
  counts.
- **A ceiling per response on saving progress**: 240 saves a minute, counted with the response's
  id once its secret has been checked. A page that meets it keeps what is left and sends it a
  little later.
- **At Cloudflare's edge, an optional rule per address**, which the operator sets and the Worker
  never sees. The Worker-side counters already keep one sender from locking others out; an edge
  rule is still useful because it stops a flood before it costs a Worker invocation. It is not
  part of this repository. [self-hosting.md](self-hosting.md) gives example rules field by field,
  and what each Cloudflare plan allows of them.

The binding counts per Cloudflare location, so each ceiling is approximate rather than an exact
global count. The demo's Turnstile adds a browser check; it is not what shares the allowance
fairly.

### Storage (D1)

- `definition`: each definition a response was started under, as JSON, under a hash of its
  content. A form that has not changed adds no row. Beside it, `withdrawn`: how many responses
  to it were taken back by the people who gave them.
- `response`: id, form id, the hash of its definition, the version of the answers' shape, a seal
  of the secret, the device class, the position, when it was created, updated and completed,
  the answer revision, and the completed response's total reached active time.
- `answer`: one row per response, question and item, with the value as JSON, the active time and
  the number of changes. The server counts a change in the statement that writes the answer.
  `save_id` is the mark of the save that last wrote the row (see below).
- `response_save`: one row per marked answer save, while its response is open: the response,
  question, item and random mark, with a flag that is true only inside the batch applying it.
  It is how a retry is known after another device's save replaced the answer since. No answer,
  no time, nothing about the person or device. A response keeps its newest 32 marks; a save
  takes the older ones away as it writes.
- `detached_answer`: a random key, the form id, the answers, and while the form is open the
  random mark of the send that stored the row (see below). The mark names no response and is
  dropped when the form closes or with the row.
- `feedback_preview`: a preview of an optional feedback copy, tied to the response and held only
  until completion or withdrawal. It freezes the connector id and version, definition hash,
  answer revision, note choice, exact approved projection, connector generation, grant reference,
  approved HTTPS origin and preparation time. The write and completion both require the same
  sending authority. A preview created before the migration must be prepared again before sharing.
- `feedback_outbox`: one immutable feedback copy committed with completion, tied inside Forms to
  its response so withdrawal or deletion can remove it. It freezes a random delivery id, send
  time, exact payload, grant reference and approved HTTPS origin from the versioned connector in
  the same completion batch. A fixture-only dispatcher can claim it for a 30-second attempt. Each
  claim is conditional on its state, lease, response, connector generation, grant reference,
  approved origin and the frozen authority in that row. Every result write checks the claim
  identity and live lease. At most ten rows are
  considered in one run and a row has at most three attempts. A retry waits at least one second
  (or a transient response's bounded `Retry-After`) and must begin strictly before the frozen send time
  reaches seven days. A terminal refusal clears the stored copy. A withdrawal or owner deletion
  removes even a claimed row, stopping future attempts; a send already in flight cannot be
  recalled. Accepted rows stay marked and cannot be claimed again. There is no route, cron caller,
  production transport or grant for sending in this slice. The cron does end a copy that nothing
  accepted once its seven days are over, which clears it, and looks only at those that ran out in
  the last two days.
- `feedback_connector`: a form's reviewed feedback destination, audience, measure and note
  question ids, approved static context, version, grant reference and approved HTTPS origin. The
  credential is never stored in D1. It is owner
  configuration, not respondent data.
- `form`: id, the owning account, title, state, the hash of the definition new responses start
  under, and when it was created and updated.
- `retired_form_id`: the id of a deleted form and the account that had it. Nothing else.
- `cron_run`: one row per step of the cron (`server/jobs.ts`): its name, when it last ran and
  whether that worked. Each step has its own catch, so one that fails stops no other, and the run
  still ends as failed. `GET /health/jobs` reads it
  ([self-hosting](self-hosting.md#watching-the-cron)).
- `user`, `session`, `account`, `verification`: Better Auth's tables, for the people who run
  forms. Deleting a `user` row in the database deletes their `form` rows and leaves the
  responses, which is why the app refuses to delete an account that still owns a form.

**Deleting a form** removes, in one batch, its responses and their answers, saves, feedback
previews and unsent copies, its feedback destination, what it kept apart, its row and every
definition it has had (`deleteForm`, `server/owner.ts`). The batch
also writes the one thing that is kept: the id and the account that had it, in
`retired_form_id`. Links to a form outlive it, so its id can be used again only by that
account; anyone else is told what they would be told about an id in use, and once the account
is deleted nobody can. The row does not refer to `user`, so that it stays. A batch the
database refuses (one too large, for instance) deleted nothing, and the owner is told so in
words, with what to do. **Deleting an account** removes the `user` row
with its sessions and password, in a statement that asks again whether it owns a form
(`deleteAccount`): the forms go first, one by one, each with its numbers in view, because
deleting a form is a decision about a study's data and deleting an account should not make it
by the way.

**An answer to a question the flow no longer asks is deleted when the answer that closed the
question is saved.** Someone who changes "stopped" to "never" has taken back why they stopped,
whether or not they go on to finish; kept until completion, it would sit in the results of
exactly the responses that were not finished. The page drops it from its own copy at the same
moment, so changing the answer back asks the follow-up again, empty. Completion applies the
rule once more, for a row that got past it, and sums the time of the remaining rows in the
same batch. The owner's responses page still prepares missing totals for older completions
in bounded batches. Deleting was chosen over marking because a mark is something every export
and count would have to remember. The rule is one function,
`reachedAnswers` in `packages/schema`, used by the server, the page and the results.

Completion reads the answer revision before reading the answers. The database advances
that revision on answer inserts and updates for unfinished responses, including saves from
an older Worker still running during a deployment. A position-only save or a retried mark
that changes nothing leaves it alone. Every completion write asks for the revision it read
and an unfinished response. If a save won in between, completion checks the new answers
and required questions before trying again, up to three attempts.

**A save that arrives twice is stored once, its time included.** The page's queue sends a save
again when no reply came, and the database may have committed it all the same: a 500 after
the commit, a connection dropped on the way back. The page cannot tell the two apart, so the
server does. The queue gives each save of an answer a mark when it is given (`saveMark`,
`lib/client.ts`: 16 random bytes, as 32 hex characters), sent in the request's `X-Save` header
and the same on every sending. The batch that writes it first records the mark in
`response_save` as pending; every write of the batch asks for that pending row, and the last
statement clears the flag. A second arrival of the same mark finds it already applied: no time
added, no change counted, no answer put back, no position moved, and the reply is the same
`saved`. Because the mark is remembered apart from the answer, this still holds when another
device's save of the same answer arrived in between. The answer's row also keeps the mark of
the save that last wrote it (`answer.save_id`), which is what lets a row written before the
ledger recognise the same save after migration. The migration backfills open responses. The
database clears the ledger on completion, including when a request handled by the previous Worker
finishes during rollout. Withdrawal, deletion and demo retention clear those rows with the response.
Exports and results read the answers themselves.

- **In a header, and never a reason to refuse.** The body of a save is read strictly, and a
  key it does not know is a 400, which the page's queue takes for an answer that cannot be
  stored, and drops. A page and the Worker that answers it are of different versions while a
  deployment rolls out, and after one is rolled back with a page still open; a mark in the
  body would have had every answer of such a page refused. A header a Worker does not know is
  one it does not read, so the body stays what every version takes
  (`lib/client.test.ts` holds a new page's body against the rule as it was before the marks).
  For the same reason a mark that is not exactly 32 hex characters is no mark, and the save
  is stored as one without. The failure has one direction: a time counted twice, never an
  answer lost. The address is the app's own, so no other origin is asked to allow the header,
  and the replies are `no-store`.

- **Random, not a count.** A number that only grows would have to be agreed between the
  devices a response is open on, each of which would count for itself, and found again by a
  page that is loaded anew; a time would trust the device's clock. A random mark needs nothing
  kept in the browser and nothing asked of the server, and holds nothing about the device.
- **A page loaded again repeats nothing.** The queue is in memory: what was waiting is gone
  with the page (lost, as before), and the page that follows reads the response from the
  server and marks its own saves anew.
- **A request without a mark is added as it always was**: a page loaded before this existed
  keeps working, and keeps the old behaviour, until it is loaded again. A row written before
  the column existed has no mark, so the first marked save of that answer is applied, and
  recognised from then on.
- **What it does not catch.** A save first written by a Worker from before the ledger, while
  a deployment rolls out, can still be missed after another device's save came between. A save
  without a mark keeps the old behaviour. And a request that uses the same mark for a different
  answer cannot be told from the first save's retry once the row itself no longer proves the
  difference; no page of ours sends one, and recognising it would mean keeping answer text or a
  fingerprint of it in the ledger.
- **A mark with another answer is a save like any other.** No page of ours sends a mark a
  second time with a different value (the queue marks a save once and never changes it). A
  request that does is stored, counted and takes back what it closes, as a save without a
  mark would: it is answered `saved`, so it has to be, and only a save whose mark and value
  the row both has is taken for one applied before.
- **The other writes.** Completing twice changes nothing: the second finds the response
  complete and answers as the first did. Withdrawing twice deletes and counts once. If a
  withdrawal request fails, the page asks for the response again. A 404 confirms that the
  response is gone. The page shows the withdrawal error if the response is still there or
  the check fails. A kept-apart answer sent twice (the person presses "send" again after a reply that
  never came) is stored as two rows: the row has nothing to recognise a resend by, on
  purpose, and giving it something is a decision about that table, not made here.

A definition is stored as one row and may weigh at most 1 MB (D1 takes no row above 2 MB); a
larger one is refused before anything is stored. One nested more than 32 levels deep is
refused before its shape is read. A question's id may not be one of the export's own column
names (`response`, `device`, `started`, `completed`, `active_seconds`), nor an item's id. No id
may be a name every object already has a property for, such as `constructor` or `prototype`.

"Deleted" means removed from the database as it is now. D1 keeps 30 days of history (Time
Travel), from which whoever runs the deployment can restore the database as it was. The app
says so wherever it deletes.

A response is checked against the definition it started under, for as long as it is open, and
the page asks that definition's questions: when the form has changed since, `GET
/api/responses/<id>` sends the stored definition along. Answers only mean something against the
questions they were given to, so the results side will read them against the same row.

### When a query of D1 fails

Everything in the Worker that asks D1 asks through `createDb` (`apps/web/src/server/db/index.ts`):
the respondent's API, the owner's API and pages, the exports, and Better Auth. It does two
things to the database Drizzle makes. The code is the one Gateweave Track and Gateweave Agents
run, with what is Forms' own said below.

- **A read that fails for a moment is sent again**, up to three times in all
  (`apps/web/src/server/db/retry-reads.ts`), before a page, a session check or a response's
  secret check is told. D1 can fail so, and so can the local runtime under load. Only a single
  `select` is sent again, on the database or on a session of it (`withSession`): a write may
  have happened although its answer was lost, and a batch, or a text with a second statement
  after a `;`, may hold writes. And only for a failure Cloudflare's D1 error list says to retry
  (a lost connection, the database's object reset or updated, a replica cut off, a node that
  could not be reached), or the local runtime's own. Everything else is the caller's at once:
  an overloaded database is not helped by more requests, and a failure nobody recognises is not
  known to be safe to repeat. The waits are about 25 and 100 ms, each times a random factor
  between 0.5 and 1.5, so reads that failed together do not come back together. Each resend is
  logged by a fixed name for the failure and the attempt's number, never with D1's words, which
  can carry what a row held. A read that works is sent once and waits for nothing.
- **What a resent read cannot change.** Everything a read prepares is decided again by a
  write, and a write goes once. An answer's save, the start of a response, a kept-apart row, a
  withdrawal, completion, a new definition and the deletion of a form are batches. Their
  statements ask again whether the response is unfinished or the form open
  (`server/statements.ts`, and `saveProgress`). Opening or closing a form and deleting an account
  are single writes, each with its condition in the statement. So a read
  that came back a moment later, with a form closed in
  between, is still followed by a statement that says no. A response's secret is checked
  against the row whichever attempt read it, and a read that failed for good is a 500, never
  the 404 a wrong secret gets: the page would take that for an address that is wrong. The
  sign-up list is a setting, not a row, and the counter of tries at a password is counted once
  per request, after the session was read, however many attempts that took.
- **A query that failed says nothing of its statement.** Drizzle's own error is `Failed query:
  select … params: …`, with every value the statement was given, and whoever catches an error
  tends to log it or show it: Better Auth logged a session read that failed, the token among
  its values, and a sign-in that failed, with the address; a page whose read failed showed the
  statement, the form's id and the account's id, in the page and in its HTML. The respondent's
  API never did (it logs an error's name only), but an answer is a value of most of what it
  writes, and that it stayed out of the logs rested on every `catch` between the database and
  the log being careful. So `createDb` throws a `DatabaseError` instead
  (`apps/web/src/server/db/query-failure.ts`), whose message is `A database query failed
  (reference 1a2b3c4d)` and nothing else. It is made where Drizzle's session prepares a query,
  the one place every builder, `db.query`, `db.get`, `db.all`, `db.run` and a transaction go
  through; a batch fails in D1's words where the binding is asked, and gets the same there, so
  what fails while a batch is put together is thrown as it is.
- **Statements written by hand go the same way.** The statements that ask again are plain SQL
  with numbered values, and the exports read answers in pages by hand. They are sent by
  `runBatch` and `readRows` (`db/index.ts`) and by nothing else: the two reach for the D1
  binding under Drizzle, through the wrapper that resends reads, and throw and log a failure
  as a `DatabaseError` with the statements' text.
- **A statement written by hand whose text could hold a value is not sent.** Such a statement
  is a string, and `WHERE response_id = '${id}'` works as well as `?1` does and would log the
  id. So `runBatch` and `readRows` read each text first (`db/hand-written.ts`) and throw,
  before the database or a log sees it and without repeating it, unless all of it is: a
  placeholder `?1` to `?n` for exactly the `n` values bound, none left out; a word of SQL from
  a list in that file, or the name of a table or column of the schema; `0` or `1`, which the
  statements count and compare with, every other number being bound (`LIMIT ?6`); a form's
  state in quotes (`'open'`), the one thing they quote; and spaces and `( ) , . = < > + *`.
  One refused statement stops its whole batch. This holds in whichever file a statement is
  written, since there is no other way to send one. What it cannot see is a value that is
  itself one of those: a `0`, a `1`, a quoted `open`, or an id spelled like a column's name.
- **What is enforced, and how firmly.** The check above runs on every statement written by
  hand, every time one is sent. Drizzle's builders and its `sql` template bind what they are
  given, which is Drizzle's doing. The ways around both are looked for by a test that reads
  the source (`db/hand-written.test.ts`), and that is a search of text, not a proof: it fails
  on `sql.raw`, on `$client`, `.prepare(`, `.client` or `session` reached by key or `Reflect`
  outside `db/`, on the binding named anywhere but in `createDb(env.DB)` and the check that it
  exists (so `const { DB } = env` fails too), and on a Drizzle database made elsewhere. Code
  that hides one of those behind another spelling gets past it, and a review has to catch it.
- **The log has what the error leaves out**, once per failure: `d1: a query failed (<kind>),
  reference <reference>: <statement>`. The statement is the text with its `?`, cut at 2,000
  characters, never the values, on the two grounds above. A batch written by hand logs all its
  statements, each cut by itself, so that a long one does not hide those after it; a batch of
  Drizzle's logs none. The cut keeps a line a line and protects nothing: a text holds no
  value at any length, and no statement is written to fit under it.
  The kind is D1's code at the start of its words, SQLite's at their end, a name for each thing
  D1 says in fixed words (the passing ones of `retry-reads.ts`, and `overloaded`,
  `queued-too-long`, `queue-full`, `cpu-reset`, `memory-reset`, `storage-timeout`,
  `response-too-large`, `too-many-api-requests`, `too-many-variables`, `syntax-error`), and a
  constraint or a missing table or column by the schema's names. Those are quoted only right
  after D1's code: never D1's words as they came, since the same words further in may be what
  a row held, and a row here can hold what a person answered. What a trigger of the migrations
  refuses with (`RAISE(ABORT, …)`) would be quoted too, from the list `REFUSALS`; the
  migrations have no such trigger so far, the list is empty, and a test checks it against the
  migrations.
- **Nothing reads a database error to decide what to answer.** An id that is taken, a retired
  id and an address that has an account are asked about before the write. Two requests for one
  id at once are told apart by asking again after the write failed (`createForm`), and a
  deletion the database refuses is "nothing was deleted" whatever the refusal was
  (`allOrNothing`). So the answers are what they were. The error's cause is an error that says
  the kind only, for code that reads a failure's causes.
- **A respondent's save that failed is still "try again".** The respondent's API answers a
  failure of the server's with a 500 and the same sentence as before, and logs the error's
  name. The page's queue (`lib/save-queue.ts`) keeps an answer that got a 500 and sends it
  again, and the page says meanwhile that saving is failing; only a refusal (a 4xx) is dropped
  and said. A save is one batch, so an answer that failed is not half stored. A save whose
  batch the database did commit, with only the reply lost, is sent again like any other, and
  is recognised by its mark: one row, no change counted, and the time the question was on
  screen (`active_ms`) added once ("A save that arrives twice is stored once", under Storage).
  The queue is in the page's memory: an answer still waiting when
  the tab is closed during an outage is lost, as it was before.
- **A page shows no error's message.** `RouteError` says that the page could not be loaded,
  and the reference if the failure has one, which it looks for in the error's causes too. A
  server function's error crosses to the browser as its message alone, so one whose reference
  is in a cause, as Better Auth's `Failed to get session` is, leaves with the reference added
  to its message (`apps/web/src/start.ts`). That file also lists the framework's guard on
  server functions, `createCsrfMiddleware`, as request middleware: a start instance replaces
  the framework's default request middleware, so without the line a server function would
  answer a page of another site with the cookie of whoever is signed in. With it, a request
  that is not from the app's own pages (`Sec-Fetch-Site`, then `Origin`, then `Referer`, and
  one with none of them) gets 403 before the function runs. The owner's API answers 500 with its own fixed
  sentence. A failing database does not tell a form that exists from one that does not:
  whoever is not its owner fails, or does not, at the same statement for both.

None of what `query-failure.ts` reaches for is in Drizzle's public types. With a session it
does not know, `createDb` throws wherever it is called, and with a prepared query sent some
other way, at the first query. The Worker itself still starts: the respondent's API makes its
database per request, so every respondent's request then answers its usual 500 sentence, and
`server/auth`, which makes the owner's database as it loads, is imported inside handlers, so
every owner's request fails at that import. Every test fails with it, which is where an
upgrade of Drizzle should stop. Either is better than the statements being in the errors
again, but it is an outage: answers the pages hold wait in their queues, and one waiting in a
tab that is closed meanwhile is lost.
A deployment without a database (a branch's Preview) is left as Drizzle made it, so it starts
and answers its 503. The schema generator's configuration (`auth/cli.ts`) asks nothing, and
makes its database without `createDb`, which refuses a stand-in that is no binding.

### What is stored about a person, and what is not

- **No network address or user agent is stored.** The open start and detached addresses read
  `CF-Connecting-IP` only as the key of a one-minute counter, with IPv6 cut to its /64 network;
  the address is in no table, response, answer, query log or invocation log. A user agent is
  never read. `device` is `phone`, `tablet` or `desk`, from the viewport's width when the
  response began. Invocation logs are switched off in `wrangler.jsonc`: they hold each request
  with the metadata Cloudflare has about it, and a promise to store nothing about who answered
  has to cover logs as well.
- **The secret** is in the address's fragment, which browsers do not send, and in a request
  header. The database keeps a seal: the response's id signed with the secret as the key (HMAC),
  checked with `crypto.subtle.verify`, which compares in constant time.
- **Detached answers** are sent after the response is closed, in a request that carries no
  response id and no secret, and are stored with no time. Their key is random because SQLite's
  own numbering is the order of arrival, which would pair each row with the response completed
  just before it. A send whose reply is lost can be retried: the page gives it a random mark of
  its own (`X-Detached-Save`, never one of the response answers' save marks), and the server
  stores the same mark with the same answers once. Changed answers need a new mark, so two rows
  for the same form never share it. The mark is not derivable from the response
  and is dropped when the form closes, when no new detached answer can arrive, or with the row.

### What an operator or an owner could still infer

"Stored without anything that names your response" is what the storage gives, and the app, the
docs and the examples promise no more than that. It is not unlinkability. Two kinds of people
could try to pair a detached answer with a response, and they can do different things.

**The form's owner** sees responses arrive, each with its time of completion. A list of
detached answers that grew beside them would pair every row with the response completed just
before it. So the owner is shown them, on the page and in the export, only when the form is
closed and holds at least five, in an order drawn anew on every read, and a row is accepted
only while the form is open. What remains for an owner:

- **Counting, on a very small study.** Five rows among five completed responses are those five
  people's, whatever the order. The threshold keeps one row from being one person; it does not
  make a handful of people a crowd.
- **Reopening and closing.** An owner who closes a form, looks, opens it again and closes it
  after the next completion sees one row more than before, and the rows are few enough to
  compare. Nothing stops this. It takes intent, and it leaves the form's state changes behind
  as the only trace.

The number of kept-apart rows is not said while a form is open either: the settings page and
its delete dialog say only that such answers, if there are any, are removed too. A number that
went up just after a completion would say that this person left something.

**The count of withdrawn responses** raises the same question for the owner. What is kept is
one number per version: a response taken back before finishing and one taken back after are
not told apart, there is no time, and no id. What an owner can still work out:

- **Which one, by looking twice.** A response that was in the list, or in an export, and is
  not there now was withdrawn or deleted. This is what tells an owner that someone withdrew,
  with or without a count; the count adds that it was the person's doing and not a deletion. An owner who exported yesterday still has those
  answers: withdrawing removes them from the server, and cannot reach a copy. The pages for
  respondents say so. Nothing in the app can prevent it; a study that promises more has to
  promise it about its own copies.
- **When, between two looks.** The count is shown without a time, but an owner who reads the
  page often knows between which two readings it rose. Completion times of the responses that
  remain narrow nothing further, since the one that left took its times with it.
- **That a kept-apart row has lost its response.** Kept-apart rows stay, so a closed form can
  hold more of them than it has completed responses. That says that some of those rows belong
  to people who withdrew, and not which.
- **On a very small study, who.** One withdrawal among three people the owner invited by name
  is not hard to place. The count does not make that worse than the missing response already
  does, and it is said here because no number can make a small group a crowd.

The count was kept, against keeping nothing, because a study reports how many withdrew, and
because started and completed counts that fell with no explanation would send an owner
looking for the reason in exactly the way described above.

**Whoever runs the deployment**, or reads its database, has all of that and more:

- **Time, through D1's history.** A response's `completed_at` is stored to the millisecond,
  and its detached answer arrives seconds later. The row carries no time, but D1 keeps 30 days
  of history (Time Travel): the database as it was at a given moment can be restored, which
  shows when a row first existed. Compared with completion times, that pairs rows with
  responses whenever completions are not close together.
- **Cloudflare's own records of requests**, to whatever extent the account keeps any. The
  Worker's invocation logs are off; the two requests still came from one connection.
- **The table itself**, without the threshold or the shuffle, which are the app's and not the
  database's.
- **A withdrawn response, for up to 30 days.** D1's history holds the database as it was
  before the deletion, and shows when the count on a definition changed.

Closing the first of those would take holding detached answers back and writing them in
shuffled batches, so that a row's first appearance says nothing about one response. That is not
built. A study that needs more than "not named" should collect contact details somewhere else.

### Why the cards behave as they do

The research is summarised in the project's plan; the design rules it led to:

| Rule                                                      | Because                                                                                      |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| No bar, no percentage; legs, groups and items in words    | A display that looks slow early raised quitting from 13% to 22%                              |
| One item to a card, every answer visible                  | Item by item beats grids: fewer skipped answers, less straight-lining                        |
| Status for the whole group first, then the follow-ups     | Follow-ups in place teach people to avoid the answer that opens them                         |
| A tap moves on, only on item cards, and can be turned off | It is liked and does not raise quitting; its risk is fewer corrections, so Back is one press |
| Moving on is said beforehand and announced                | WCAG 3.2.2 (On Input), 4.1.3 (Status Messages)                                               |
| Number keys act only while focus is inside the card       | WCAG 2.1.4 (Character Key Shortcuts)                                                         |
| Ranking by picking in order, never by dragging            | WCAG 2.5.7 (Dragging Movements)                                                              |
| Controls at least 44 pixels, nothing wider than 320       | WCAG 2.5.5 (Target Size), 1.4.10 (Reflow)                                                    |
| No timers, no points, no swiping                          | Game mechanics lowered completion in both adult experiments                                  |
| A look back at each group's answers before moving on      | Reasoning, not a finding: see below                                                          |
| Marks for one group's items, and nothing wider            | Reasoning, not a finding: see below                                                          |

Two of these rest on reasoning from what was measured, not on a study of the thing itself:

- **The look back.** What was measured is the cost it answers: with automatic forwarding people
  changed about half as many answers (Giroux et al. 2019, 20,574 respondents), and fewer in
  Selkälä & Couper 2018; a third of those who disliked it said changing an answer was hard.
  The research file reads this as the one risk of moving on by itself. That a list of a
  group's answers, each one press from its card, brings corrections back is our inference. No
  study of such a review step was found. The record of changes per answer is what would show
  whether it works.
- **The marks.** What was measured is the bar: a constant progress indicator does not reduce
  quitting across 32 experiments (Villar, Callegaro & Yang 2013), and one that looks slow early
  raised it from 13% to 22%. No study was found of marks that cover one group and never the
  form. That a handful which fills within a minute does not crawl is reasoning; if quitting
  inside long groups turns out higher with them, they should go.

`minutes` on a section is its author's estimate, shown on the opening card as "About 3 minutes".
Stating a length lowers starts a little (62% to 75% started across 10, 20 and 30 minutes in one
experiment), so it is the author's choice to give one, and nothing counts it down.

### What happens when an item's card is answered

The chosen answer fills with the accent and shows a tick from the input's own `:checked` state,
so nothing waits on a script. The card then stands still for 260 ms, leaves in 90 ms, and the
answer is stored and the next card shown 350 ms after the tap (`PAUSE_MS` and `HOLD_MS` in
`components/cards.tsx`; the keyframes in `styles.css`). The next card arrives in 110 ms.

The leaving happens inside the pause, and the pause is two timers that do not know whether
anything moved. A person who asked for less motion sees no slide and waits exactly as long. So
the active time stored for an answer means the same for both: from the card being put up to the
answer being stored, pause included, and the next card's time starts when it is put up. Back and
the buttons move at once.

The look back and the opening of a group are cards of the page, not steps of the flow
(`lib/deck.ts`). They ask nothing, and a response's stored position is always a step: on one of
these cards it is the step beside it.

The marks of a group of up to six items are buttons, 44 pixels square each. A longer group's
marks are a picture only, for every pointer: not buttons, not focusable, and hidden from screen
readers, which have the place in words. Back and the look back do the going back. A mark that
waits for its answer is drawn in the colour of quiet text, for 3 to 1 against the card.

On a phone, a card with something to press inside it lies on the bar; an opening or an
introduction, with nothing to press, stands in the middle of the space above the bar.

### Security

Every page answers with a content security policy that allows its own files only, with a nonce
for the scripts the server renders, and no inline styles. No page may be framed
(`frame-ancestors 'none'`), except a form's pages on the respondent origin, which allow the one
host its published definition registers ("Embedded respondent origin" above). In the public
demo, where Start checks for a person with Cloudflare Turnstile, the policy also allows
Cloudflare's challenge address. A form's text is rendered from data, and its links may only be
`http`, `https` or `mailto`.

Server code is imported inside handlers (`await import("#/server/…")`), so none of it reaches
the browser's bundle. A test reads the built bundle to hold that.

## Not built yet

These are seams, not features: the builder, teams and sharing a form's results, signing in
through Gateweave ID, email (and with it password reset), an API that writes (machine keys only
read one form), webhooks, and a second layout for comparison.

A response that can no longer be taken back by the person who gave it (its form is closed, or
the form's rule is `"until-complete"`) is deleted by the form's owner, who cannot tell which
response is whose: a respondent who wants theirs removed has to give the owner its id. And
what a form kept apart can only be removed by its content, by the owner once the form is
closed and shows it, or by whoever runs the deployment.
