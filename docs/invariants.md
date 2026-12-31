# Invariants

These are load-bearing. Breaking one breaks a study's data or a respondent's privacy, usually
silently.

1. **The definition is the contract.** The pages, the server's checks and the importer all read
   `packages/schema`. A breaking change to a shape raises `DEFINITION_VERSION` or
   `ANSWERS_VERSION`. Ids are what answers are stored under: never derive behaviour from wording.
2. **The server decides.** Every answer is checked against the definition in
   `apps/web/src/server/responses.ts` before it is stored, and the server counts changes itself.
   What the browser checks is for the person's benefit only. The page's queue sends a save
   again when no reply came, so a save applies once: the queue marks it, and the database
   remembers each applied mark in `response_save` while the response is open, since the
   answer's row (`answer.save_id`) can hold only the last one. A retry with an applied mark
   changes nothing. The mark travels in the `X-Save` header,
   never in the body, and one that is missing or malformed is no mark: a page and the Worker
   can be of different versions, and the failure must be a time counted twice, never an
   answer refused. Nothing new goes into the body of a save for the same reason.
3. **A response's secret stays out of every address and log.** It lives in the fragment of the
   page's address and in the `Authorization` header. The database keeps a seal of it
   (`server/secret.ts`), checked with `crypto.subtle.verify`. Never put it in a path, a query, a
   cookie or a log line.
4. **Nothing about the person is stored.** No network address, no user agent, in tables or in
   logs. `device` is the viewport's rough width. Keep invocation logs off in `wrangler.jsonc`.
   The ceilings on the two open addresses are counted per form: never key a limit, a log or a
   row by anything about the sender. Limits per address belong at Cloudflare's edge. One
   exception, on the accounts' side only: requests to `/api/auth/*` are also counted per
   sender (`server/auth/index.ts`), with the address as the counter's key and nowhere else.
5. **A detached answer is stored without anything that names its response**: no response id,
   no time, no order of arrival, and it is sent in a request without the response's secret. The
   response's own address refuses a detached question. Do not add a column, a log or a header
   that would pair the two, and never show or export a detached answer beside a response: the
   owner's "Kept apart" page and its export answer only for a closed form with at least five
   rows, in an order drawn anew on every read, and a row is accepted only while the form is
   open: an owner who watched rows arrive beside completion times could pair them.
   That is all it is: an operator can still infer a pairing (see
   "What an operator or an owner could still infer" in `architecture.md`), so never write "cannot be
   linked" or "anonymous" in the app, the docs or an example.
6. **How the cards behave is evidence, not taste.** No progress bar or percentage. Follow-ups
   after the group's status questions, never under the answer that opened them. Moving on by
   itself only on item cards, said beforehand, announced, and switchable. No dragging, no swiping,
   no timers, no points. The table in `architecture.md` gives the reason for each; change
   one only with evidence, and say which.
7. **Accessible by construction.** Radios and checkboxes are real inputs. Number keys act only
   while focus is inside the card. Every control is at least 44 pixels in both directions, and
   nothing scrolls sideways at 320 pixels. Each new card takes the focus at its heading.
8. **Server code never reaches the browser bundle.** In routes and server functions, import
   server modules dynamically inside the handler, as `apps/web/src/lib/forms.ts` does.
9. **Other people's forms stay out of the repository.** A real questionnaire belongs to its
   authors. Tests, fixtures, examples and docs use forms made up for the purpose.
10. **Migrations are append-only.** Generate them with `bun run --cwd apps/web
    db:generate` and commit them. Never edit one that has been merged.
11. **Every string the app shows is in `apps/web/src/lib/strings.ts`.** A form's own wording
    comes from its definition. One exception: what the owner's API refuses with (a definition's
    problems, the importer's notes) is written where it is found, in `packages/schema`,
    `packages/tally-import` and `server/owner.ts`, and shown as it comes.
12. **A response belongs to the definition it started under.** That definition is stored
    (`definition` table) and is what the response is checked against and read with, whatever the
    form says today. Never validate or interpret a response against the current form. Results
    are worked out per definition, never across two.
13. **A form's results are its owner's alone.** Every owner page, server function and address
    under `/api/owner` gets the form from `ownedForm` (`server/owner.ts`), and nothing else
    reads a response for an account. A missing form, someone else's and no session get the
    same "not found", byte for byte: never answer "not yours". A new route gets a line in
    `test/ownership.test.ts`.
14. **Accounts and respondents do not meet.** Nothing under `/f/` or the respondent's API reads
    a session or a cookie; nothing on the owner's side accepts a response's secret. A request
    that changes something for an account must come from the app's own origin
    (`server/owner-api.ts`), so that this does not rest on the cookie's `SameSite` alone.
    Sessions store no network address and no user agent either.
15. **A number comes with what it is out of.** Every results page says which version and how
    many responses it counts, "seen" and "answered" stay apart, and a median of nothing is
    nothing. The arithmetic lives in `packages/results`, with tests whose expected numbers are
    worked out by hand in the comments.
16. **An answer that was taken back is gone.** When a saved answer closes a question, what was
    answered under it is deleted in the same write (`reachedAnswers`, `server/responses.ts`),
    and `packages/results` reads every response through `reached`, so that a row which escaped
    is still on no page and in no export. A new aggregate or export takes its records through
    `allReached`.
17. **An id with answers under it cannot be taken**, by anyone, examples included. Responses
    can outlive their form, and whoever took the id would be shown them. And a build that
    serves the examples is never deployed: every script that deploys runs
    `scripts/check-deploy.mjs` between building and deploying. The one deliberate exception is
    Gateweave's public demo environment, which serves the made-up examples behind its banner,
    closed sign-up, Turnstile check and daily deletion; no other deployment may carry the demo
    switch.
18. **Taking answers back is the server's decision, and leaves a number.** A finished response
    can be withdrawn with its secret while its form is open and the definition it began under
    says `until-closed`; the statements that delete ask again (`withdrawResponse`). A closed
    form, a wrong secret and a missing response get the same 404, byte for byte. What is kept
    is `definition.withdrawn`, a count: never add a time, an id or a flag that would say which
    response or when. What a form keeps apart cannot be found from a response and stays, and
    every page that withdraws says so.
19. **A respondent is told who is asking and what is kept.** A form cannot be opened without a
    `controller` (`notOpenable`, `server/owner.ts`), and its first page shows it with a link to
    `/f/<form>/stored`. That page is built from the schema (`server/stored.ts`): a new column
    in `response`, `answer` or `detached_answer` gets a line in `strings.stored.columns`, and
    `test/stored.test.ts` fails until it has one. Examples and fixtures name a made-up
    controller.
20. **Deleting a form deletes everything under its id, in one batch, and retires the id.**
    `retired_form_id` keeps the id and the account that had it, nothing else: that account
    may use the id again, anyone else gets the refusal an id in use gets, and once the account
    is deleted the id is retired for good. An old link must never open another person's form,
    which is also why a page asked for under a version the form never had (`?v=`) is not
    found. An account is deleted only when it owns no form, and only with its current
    password, checked by Better Auth and counted per account. Both deletions are the owner's
    alone, and "not found" for anyone else like every other owner address. A batch the
    database refuses answers in words that nothing was deleted, never with a bare 500.
21. **A statement that depends on something read earlier asks again**, and lives in
    `server/statements.ts` with a test that runs it in the losing order: the other request
    first, then the statement, against the migrated database. Do not test a race by hoping
    for one.
22. **A statement's text holds no value.** Everything that asks D1 goes through `createDb`,
    which logs a failed statement's text and throws an error without it ("When a query of D1
    fails" in `architecture.md`). An answer is a value of most writes, so values are
    bound. A statement written by hand is sent by `runBatch` or `readRows`
    (`server/db/index.ts`) and no other way, and they refuse one whose text is more than
    `?1` to `?n` for its `n` values, SQL's words, the schema's names, `0`, `1` and a form's
    quoted state (`server/db/hand-written.ts`): a new keyword is added to its list, never a
    value to a text. That check is enforced on every send. The rest is searched for in the
    source by `db/hand-written.test.ts` and is yours to keep: no `sql.raw`, no `$client` or
    `session.client`, and the binding named only in `createDb(env.DB)`. Never read a
    database error's message to decide an answer, and never show or log Drizzle's own error.
    A trigger that refuses with new words is added to `REFUSALS` in
    `apps/web/src/server/db/query-failure.ts`. What the log of a failed query holds is said
    to respondents (`strings.stored.log`) and to operators (`data.md`): change it only
    together with both.
