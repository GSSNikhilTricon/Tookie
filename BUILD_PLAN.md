# Steer — Build Plan (4-way split)

Last updated: Nov 28, 2026. Live version: https://claude.ai/artifact/QLNYaxecfcMhwAXczhAaHo

## Overview

Today's goal: a demo-ready Steer that answers questions from Acme Lending's docs with checked sources and runs three workflows from chat, including the 8-page Bridge loan, and fetches or changes data straight from the chat (chat mode). The risky parts are already proven, so today is building and polishing, not research.

**Already proven:**

- The runner drives Acme Lending from JSON workflow docs across page loads, stops before Save/Submit, and fails safely with clear reasons (Add a condition, Request a draw).
- The AI side passes 11 of 11 checks on Groq's free `gpt-oss-120b`: routing, extracting values, asking for missing details, multi-turn, answers with checked quotes, "I don't know".
- Both flows were verified end to end in the browser.

| # | Role | Owns | Headline deliverable |
| --- | --- | --- | --- |
| 1 | AI quality | `brain.js`, `llm.js`, `prove-ai.mjs` | Faster, tighter answers; tests for every workflow and doc |
| 2 | Knowledge and admin | `knowledge/`, `admin/`, admin routes in `server.js` | Richer knowledge set; admin page to manage docs; role tags |
| 3 | Workflows | `workflows/`, `acme-lending/` | New Bridge loan workflow (8 pages) and Clear a condition |
| 4 | Panel and demo | `widget/steer.js`, demo assets | Panel fixes and polish; demo script, slides, backup video |

**Priority if time runs short:** Person 3's Bridge loan workflow and Person 4's panel fixes come first; they make or break the demo. Person 2's admin page is the first thing to cut.

### New requirement: chat mode

The chat becomes a single interface that does the work without the user navigating anywhere.

- **"Get something"** ("Show Priya Shah's open conditions", "How much rehab budget is left on Maria's loan?"): Steer fetches the data from the app's API and shows it in the chat as a table or card. Runs immediately; reading changes nothing.
- **"Do something"**: preview in the chat, the user confirms, Steer calls the app's API, then reads the record back and shows what changed. Nothing is reported as done until the read-back confirms it.
- **Calls run from the panel in the user's own logged-in session**, so the app's permissions still apply. The model never calls anything itself.
- **Page mode stays** for apps or tasks without an API, and for "show me how" in the demo. Pitch line: *Steer uses your app's API when it has one, and drives the screens when it doesn't.*

New tasks are marked **(chat mode)** below. Estimated effort: about half a day across Persons 1, 3 and 4. Person 2 is unaffected.

## Shared contracts and team rules

Agree on these in the first hour. After that, fields may be **added** but never renamed or removed without telling everyone.

### Contract 1: chat response (`POST /api/chat`)

Person 1 produces it; Person 4's panel consumes it.

```json
{
  "intent": "question | action | question_and_action | none",
  "reply": "short sentence",
  "answer": { "text": "...", "sources": [{ "title": "...", "quote": "..." }], "answered": true },
  "action": { "workflowId": "...", "params": {}, "missing": [], "question": "...", "summary": "..." },
  "timings": { "routeMs": 0, "answerMs": 0 }
}
```

**Chat mode additions:** `action.kind` is `"read"` or `"write"` (missing means `"write"`, so older workflows keep working). Read actions with nothing missing are run straight away by the panel; there is no preview.

### Contract 2: workflow doc (`workflows/*.json`)

Person 3 writes them; Person 1's AI and Person 4's runner read them.

- Top level: `id`, `name`, `description`, `params`, `example`, `steps`.
- Param types: `text`, `choice` (with `options`), `date`, `number`, `list` (with `fields`, `min`, `max`).
- Step actions: `navigate`, `fill`, `select`, `click`, `clickFirst`, `waitFor`, `check`, `upload`, plus `repeat` blocks. Step options: `label`, `expect` (`urlMatches`, `visible`), `optional`, `irreversible`, `failMessage`, `onlyIfIndexAbove`, `fileName` (upload).
- A new action type is requested by Person 3 and built by Person 4 in the runner first.

**Chat mode additions** (all optional, so existing page-mode docs stay valid):

- `kind`: `"read"` or `"write"`.
- `calls`: a list of API calls run in order, each `{ "method": "GET|POST|PUT", "path": "/api/...", "body": {...}, "as": "name" }`. Paths and bodies use the same `{{param}}` templates; `as` saves the response for later calls (`{{loan.id}}`).
- `find`: picks one record from a list response, e.g. `{ "from": "loans", "where": { "borrower.borrowerName": "{{borrower}}" }, "as": "loan" }`. No match stops with a clear message; more than one match asks the user which.
- `show`: how to render the result in the chat, `{ "table": "<path>", "columns": [...] }` or `{ "card": "<path>", "fields": [...] }`.
- `verify` (writes only): a read-back call plus the condition that proves the change happened.
- A workflow may have both `steps` (page mode) and `calls` (chat mode). The panel uses `calls` by default and offers "Show me on the page" when `steps` exist.

**As built (4.10–4.11):** copy `steer/workflows/loan_conditions.json` (read, table), `loan_summary.json` (read, card) or `add_condition.json` (write, with `verify`).

- `find` is an item inside `calls` (or `verify.calls`): `{ "find": { "from", "where", "as", "option", "failMessage" }, "label" }`. `where` tries an exact match (case-insensitive) first, then "contains". `option` is the button text when several records match (templated against each record).
- `verify`: `{ "calls": [...] }`, using the same item format. If any of these fail, the panel says the change was sent but not confirmed.
- `aggregate` is an item inside `calls`, for dashboards: `{ "aggregate": { "from", "unwind"?, "where"?, "groupBy"?, "metrics": { name: { "op": "count|sum|avg|min|max", "path"?, "where"? } }, "sort"?, "as" } }`. `unwind` flattens a child list (each child gets `parent`). `where` values of "" or "All" are ignored. `groupBy` is a path, or `{ "on": "{{param}}", "paths": { "Label": "path" } }` so the user picks the breakdown. Output: a list of `{ group, ...metrics }` at `as`, the overall totals at `<as>Total`, and the chosen label at `<as>By`. All math runs in code, never in the model.
- `show.tiles`: `[{ "label", "path"|"template", "format"? }]` stat tiles above the table or card. A table column with `"bar": true` draws a bar sized to the largest value. See `pipeline_dashboard.json` and `conditions_dashboard.json`.
- `sort` and `groupBy` both accept `{ "on": "{{param}}", "paths": {...} }`. The runner also sets `<as>Filters` (" · Purchase, TX") for titles.
- Custom dashboards: the model turns a free-form question ("total loan amount by state for purchase loans") into a dashboard workflow's choice params; code does the rest. Any read table result has a Pin button. Pins (workflow id + params only, never data) live in localStorage `steer.pins`; the 📊 header button opens "My dashboard", which re-runs every pin live on open and on Refresh.
- `show`: `title`, `link` (the "Open in Acme" link) and either:
  - `table` (path to a list) with `columns: [{ label, path | template, pill, format }]`, optional `filter` (empty or "All" is ignored) and `empty`;
  - `card` (path to a record) with `fields: [{ label, path | template, pill, format, from: "root" }]`.

  `format` is `money` or `date`. `from: "root"` reads from all saved responses, not just the card's record.
- Every `label`, `path`, `body` and `show` text is templated with params plus everything saved with `as`.

### Contract 3: knowledge doc (`knowledge/*.md`)

Person 2 writes them; Person 1's code reads them.

- Markdown, first line `# Title`.
- New: an optional second line `Roles: owner, employee` (defaults to everyone). Person 1 filters by it; Person 2 sets it.
- All content fictional. No real company names, data or documents.

### Team rules

- **One owner per file.** `server.js` routes: Person 2 adds admin routes; everyone else asks first.
- **Git:** one repo with `steer/` and `acme-lending/`, one branch per person, merge to `main` at least twice today.
- **After every merge:** run `node prove-ai.mjs` (must stay green) and the browser checks in the checklist at the end.
- **Never commit** `config.json` (API keys). Each person keeps their own.
- **Groq free tier:** each person uses their own key, so rate limits don't collide.

## Person 1: AI quality

**Goal:** every answer is fast, grounded and honest; every action request is routed and filled correctly. **Owns:** `brain.js`, `llm.js`, `prove-ai.mjs`.

| # | Task | Done when |
| --- | --- | --- |
| 1.1 | **Send only relevant docs per question.** Score each knowledge doc by keyword overlap with the question (title weighted higher) and send the top 2. Always include a doc if its title is named in the question. | Policy and KT questions still pass; tokens per question drop by at least half; Groq rate-limit retries during `prove-ai.mjs` drop noticeably. |
| 1.2 | **Tighten "I don't know".** Only name a person if the documents link them to that topic. | "What's our parental leave policy?" answers "I don't know" without suggesting Laura Brennan. |
| 1.3 | **Stricter quotes.** Ask for shorter quotes (one sentence or less) and re-ask once if no quote verifies. | Across `prove-ai.mjs`, unverified quotes are 0 or 1 in total. |
| 1.4 | **Role filter.** Read the `Roles:` line from each knowledge doc; `/api/chat` accepts a `role` (`owner` or `employee`) and only uses docs that role may see. | A test case: an employee asks about an owner-only doc and gets "I don't know". |
| 1.5 | **Short conversation memory.** "Do the same for James Carter" after a completed action reuses the previous values. | A new multi-turn test case passes. |
| 1.6 | **Tests for every new workflow and doc** from Persons 2 and 3, at least one complete and one incomplete request per workflow. | `prove-ai.mjs` has at least 14 cases and all pass. |
| 1.7 | **Friendly errors.** Rate limit and model errors return a clear message the panel can show ("The AI is busy, try again in a few seconds"). | Turning off the network or using a bad key shows a readable message in the panel, not a stack trace. |
| 1.8 | **(chat mode)** Route "get" requests to read workflows and extract their filters (borrower, status, loan ID). Return `action.kind`. When a request could be a read or a question ("What conditions are open on Priya's loan?"), prefer the read workflow, since live data beats docs. | New test cases pass: 3 read requests route to the right read workflow with filters; a policy question still goes to the docs. |

**Must not change:** the chat response format (Contract 1) without telling Person 4.

**Depends on:** Person 2 for the `Roles:` line; Person 3 for new workflow docs (test cases).

**Definition of done:** all `prove-ai.mjs` cases green on Groq's free tier, and the average time per message (excluding rate-limit waits) is under 3 seconds.

## Person 2: Knowledge and admin

**Goal:** Steer knows enough about Acme Lending to impress a project owner, and an admin can manage what it knows without touching code. **Owns:** `knowledge/`, a new `admin/` page, admin routes in `server.js`.

| # | Task | Done when |
| --- | --- | --- |
| 2.1 | **More knowledge (fictional).** Add: a Rental (DSCR) program guide; a Ground-up construction guide; a KT transcript for the conditions process (who clears what, typical turnaround); a short "Who's who" doc (roles and responsibilities of Laura, Raj, Emily, Marcus, Daniel). Keep every rule consistent with Acme Lending's README. | 7 knowledge docs total; 5 new demo questions (listed in the doc) each get a correct, sourced answer. |
| 2.2 | **Role tags.** Add a `Roles:` line to each doc (Contract 3). Mark at least one doc owner-only, for example "Q3 portfolio review (confidential)". | Person 1's role filter test passes against your docs. |
| 2.3 | **Admin page** at `http://localhost:4400/admin`: list knowledge docs and workflow docs; upload a `.md` knowledge doc or `.json` workflow doc; delete one; show each doc's title and roles. | A new doc uploaded on the page is used in the very next chat answer, with no restart. |
| 2.4 | **Validation on upload.** Reject a workflow doc that's missing `id`, `params` or `steps`, or that isn't valid JSON, with a clear message. Reject a knowledge doc without a `#` title. | Uploading a broken file shows a readable error and changes nothing. |
| 2.5 | **Demo question list.** 8 to 10 questions that show off the knowledge (policy, history, people, process, one "I don't know"), with the expected answer for each. | Shared with Person 1 (tests) and Person 4 (demo script). |

**Must not change:** existing doc titles that tests reference; the knowledge doc format beyond the `Roles:` line.

**Depends on:** nothing to start. Coordinate the `Roles:` format with Person 1 in the first hour.

**Definition of done:** admin page works end to end (upload, use, delete); the 5 new demo questions answer correctly with sources; no real company content anywhere.

**If time runs short:** cut 2.3 and 2.4 first. Adding a file to the folder works fine for the demo; mention the admin page as roadmap.

## Person 3: Workflows

**Goal:** Steer can do the demo's headline task (a full Bridge loan application) plus one more, and fails visibly and safely when the app changes. **Owns:** `workflows/`, `acme-lending/`.

| # | Task | Done when |
| --- | --- | --- |
| 3.1 | **New Bridge loan workflow** (`new_bridge_loan.json`), individual borrower, purchase: 8 pages (Loan program, Borrower, Property, Loan terms, Exit strategy, Documents, Declarations, Review). Params: borrower name, email, credit score, citizenship, address, city, state, ZIP, property type, purchase price, as-is value, loan amount, term, rate type, interest-only, closing date, exit strategy, exit date, exit value, exit plan. Documents: set every status to "Will provide before closing" (no file uploads). Declarations: all "No". Stops before **Submit loan**. | Runs from the "Test a workflow" button with its example values and stops at Submit with nothing flagged on the review page. |
| 3.2 | **Field IDs** come from `acme-lending/public/loan-schema.js`: each field's `id` is its `name` (for example `#loanProgram`, `#borrowerName`, `#exitStrategy`). Each page's **Next** is `#next`; check the URL after each Next with `expect.urlMatches`, for example `/loans/new/borrower`. | Every Next step has an `expect` that catches a blocked page. |
| 3.3 | **Certification checkbox** on Declarations uses the `check` action (now available). | The full workflow runs and ticks the box. |
| 3.4 | **Clear a condition workflow** (`clear_condition.json`): find the loan by borrower, open Conditions, upload a document with the `upload` action (now available), mark the condition satisfied. | Runs from the test button; the loan's status updates (AL-1002 becomes Clear to close). |
| 3.5 | **UI-change demo.** With **Settings → Simulate a UI change** on, the Bridge workflow must stop at Loan terms with a clear message such as "Couldn't find the field for Loan amount". | Toggle on, run, see a clean stop with nothing submitted; toggle off, run, it works. |
| 3.6 | **Write good descriptions** in each workflow doc (`description` and each param's `description`). The AI routes on these. | Person 1's new test cases for your workflows pass. |
| 3.7 | **(chat mode)** Read workflows using the API: loan summary, open conditions on a loan, remaining rehab budget by category, draw history. Each with `calls`, `find` and `show`. | Each runs from the test button and shows a correct table or card in the chat for the sample loans. |
| 3.8 | **(chat mode)** Add `calls` and `verify` to the write workflows: Add a condition (`POST /api/loans/:id/conditions`), Request a draw (draw-drafts endpoints), Clear a condition. Keep their existing `steps` for page mode. | Each write runs from the chat after Confirm, and the result card shows the record read back from the API (for example new condition C-3). |

**Must not change:** existing workflow IDs (`add_condition`, `request_draw`) or Acme Lending field IDs, which existing workflows depend on.

**Depends on:** Person 4's chat-mode runner (4.10) for 3.7 and 3.8.

**Definition of done:** three workflows run from chat end to end (Add a condition, Request a draw, New Bridge loan); the UI-change demo stops cleanly; every new workflow has at least 2 test cases in `prove-ai.mjs`.

## Person 4: Panel and demo

**Goal:** the panel feels finished and trustworthy on stage, and the team has a rehearsed demo with a backup. **Owns:** `widget/steer.js`, demo script, slides, backup video.

| # | Task | Done when |
| --- | --- | --- |
| 4.1 | **New runner actions:** `check` (tick or untick a checkbox) and `upload` (attach a generated placeholder file to a file input). **DONE** | Person 3's Bridge workflow ticks the certification box. |
| 4.2 | **Pop-up gap.** The panel moves into an open modal dialog so it stays clickable, and collapses if it covers the button the person must click. **DONE** | During "Add a condition", the panel's buttons work while the dialog is open. |
| 4.3 | **Typing indicator** while waiting for `/api/chat`, and a disabled Send button. **DONE** | No double-sends; the user always sees that Steer is working. |
| 4.4 | **Editable preview.** Each value in the preview card can be edited before **Run it**. | Changing the due date in the preview changes what gets filled. |
| 4.5 | **Clearer run view.** Show "Step 6 of 17", the current step highlighted, and a final summary. On failure, show the reason in plain words at the top. | A teammate who hasn't seen it before can tell what's happening without help. |
| 4.6 | **Sources look good.** Answers show sources as small cards (document title + quote); long answers are readable. | Policy questions look polished in a screenshot. |
| 4.7 | **Reliable Stop and Clear,** including mid-navigation. | Stop during a draw run halts within one step and nothing more is filled. |
| 4.8 | **Demo script** (5 minutes): 1 policy question, 1 KT question, 1 "I don't know", 1 incomplete request with a follow-up, a chat-mode read, the Bridge loan run, the UI-change failure. Use Person 2's demo questions. | Rehearsed twice end to end by someone other than the author. |
| 4.9 | **Slides and backup video.** Pitch slides (problem, how Steer differs, demo, architecture, roadmap) and a screen recording of the full demo. | Video saved locally and on a USB drive or shared drive. |
| 4.10 | **(chat mode)** API runner in the panel: run calls in order with templates, `find`, saved responses, and `verify`; same-origin requests so the user's session applies. Stops with a clear reason on an error response. | One read and one write workflow run end to end from the chat with no page navigation. |
| 4.11 | **(chat mode)** Result rendering: tables and cards from `show`; first 10 rows plus a count; status pills; a "Show me on the page" button that starts page mode when the workflow has `steps`. | Results are readable in a screenshot; "Show me on the page" works for Add a condition. |
| 4.12 | **(chat mode)** Bigger chat view: an expand button that makes the panel full height and wider, so tables fit. | A 5-column table fits without horizontal scrolling when expanded. |

**Status:** 4.1–4.3 and 4.10–4.12 are done and tested, on branch `person4-panel`. Templates for Person 3 are `loan_conditions.json`, `loan_summary.json` and `add_condition.json`. Next: 4.5–4.7.

**Must not change:** how the panel reads Contract 1; ask Person 1 before relying on a new field.

**Depends on:** Person 3's Bridge workflow and Person 2's demo questions for 4.8 and 4.9. Everything else can start immediately with the existing workflows.

**Definition of done:** a full rehearsal runs without anyone touching code; the backup video exists.

## Timeline and integration checklist

The longest chain is Person 4's chat-mode runner, then Person 3's chat-mode workflows, then the demo rehearsal. Keep that chain moving first.

| When | Everyone | Person 1 | Person 2 | Person 3 | Person 4 |
| --- | --- | --- | --- | --- | --- |
| Hour 1 | Repo set up; agree Contracts 1–3 | Start 1.1 | Agree `Roles:` with P1; start 2.1 | Start 3.1 (pages 1–5) | Ship 4.1 `check` (done) |
| Midday merge | Merge, run checklist | 1.1–1.3 done | 2.1–2.2 done | Bridge runs from test button | 4.2–4.3 done; start 4.10 |
| Afternoon | | 1.4–1.6, 1.8 | 2.3–2.5 | 3.4–3.8 | 4.10–4.12, then 4.5–4.7 |
| Final merge | Feature freeze | 1.7, tests green | Demo questions final | UI-change demo works | Rehearse twice, record video |
| Last hour | Fix only what breaks the demo | | | | |

**Chat mode slots into the afternoon:** Person 4 builds 4.10–4.11 first (with one read and one write workflow as templates), then Person 3 converts the rest (3.7–3.8) and Person 1 adds routing and tests (1.8). Person 4's 4.4–4.7 polish moves after chat mode; if time runs short, cut 4.4 (editable preview) before any chat-mode task.

### Run after every merge

- [ ] `node prove-ai.mjs` passes (all cases)
- [ ] Policy question: "What's the max loan on a fix and flip, and why did it change?" answers with sources
- [ ] Incomplete request: "Add a title condition to James Carter's loan" asks for the missing details; the follow-up reply produces a preview
- [ ] Add a condition from chat runs and stops at Save condition
- [ ] Request a draw from chat runs 3 pages and stops at Submit draw request; a $15k Kitchen request stops with "only $12,000 remains"
- [ ] New Bridge loan from chat runs 8 pages and stops at Submit loan (once 3.1 lands)
- [ ] Chat mode read: "Show Priya Shah's open conditions" shows a table in the chat with no page change
- [ ] Chat mode write: "Add a title condition to James Carter's loan, assigned to Raj, due next Friday" previews, runs after Confirm, and shows the new condition read back from the API
- [ ] "Show me on the page" on a write starts page mode and stops at Save condition

Before each run: **Settings → Reset demo data** in Acme Lending, and **Clear** in the Steer panel.
