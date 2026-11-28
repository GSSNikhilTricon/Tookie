# Steer — Build Plan (4-way split)

Nov 28, 2026 · @Nikhil TC

## Overview

Today's goal: a demo-ready Steer that answers questions from Acme Lending's docs with checked sources and runs three workflows from chat, including the 8-page Bridge loan. The risky parts are already proven, so today is building and polishing, not research.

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

### Contract 2: workflow doc (`workflows/*.json`)

Person 3 writes them; Person 1's AI and Person 4's runner read them.

- Top level: `id`, `name`, `description`, `params`, `example`, `steps`.
- Param types: `text`, `choice` (with `options`), `date`, `number`, `list` (with `fields`, `min`, `max`).
- Step actions today: `navigate`, `fill`, `select`, `click`, `clickFirst`, `waitFor`, plus `repeat` blocks. Step options: `label`, `expect` (`urlMatches`, `visible`), `optional`, `irreversible`, `failMessage`, `onlyIfIndexAbove`.
- A new action type (for example `check` for checkboxes or `upload`) is requested by Person 3 and built by Person 4 in the runner first.

### Contract 3: knowledge doc (`knowledge/*.md`)

Person 2 writes them; Person 1's code reads them.

- Markdown, first line `# Title`.
- New: an optional second line `Roles: owner, employee` (defaults to everyone). Person 1 filters by it; Person 2 sets it.
- All content fictional. No real Toorak names, data or documents.

### Team rules

- **One owner per file.** `server.js` routes: Person 2 adds admin routes; everyone else asks first.
- **Git:** one repo with `steer/` and `acme-lending/`, one branch per person, merge to `main` at least twice today.
- **After every merge:** run `node prove-ai.mjs` (must stay green) and the 5 browser chat tests in the checklist at the end.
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

**Definition of done:** admin page works end to end (upload, use, delete); the 5 new demo questions answer correctly with sources; no real Toorak content anywhere.

**If time runs short:** cut 2.3 and 2.4 first. Adding a file to the folder works fine for the demo; mention the admin page as roadmap.

## Person 3: Workflows

**Goal:** Steer can do the demo's headline task (a full Bridge loan application) plus one more, and fails visibly and safely when the app changes. **Owns:** `workflows/`, `acme-lending/`.

| # | Task | Done when |
| --- | --- | --- |
| 3.1 | **New Bridge loan workflow** (`new_bridge_loan.json`), individual borrower, purchase: 8 pages (Loan program, Borrower, Property, Loan terms, Exit strategy, Documents, Declarations, Review). Params: borrower name, email, credit score, citizenship, address, city, state, ZIP, property type, purchase price, as-is value, loan amount, term, rate type, interest-only, closing date, exit strategy, exit date, exit value, exit plan. Documents: set every status to "Will provide before closing" (no file uploads). Declarations: all "No". Stops before **Submit loan**. | Runs from the "Test a workflow" button with its example values and stops at Submit with nothing flagged on the review page. |
| 3.2 | **Field IDs** come from `acme-lending/public/loan-schema.js`: each field's `id` is its `name` (for example `#loanProgram`, `#borrowerName`, `#exitStrategy`). Each page's **Next** is `#next`; check the URL after each Next with `expect.urlMatches`, for example `/loans/new/borrower`. | Every Next step has an `expect` that catches a blocked page. |
| 3.3 | **Certification checkbox** on Declarations needs a new `check` action. Request it from Person 4 in the first hour; until it lands, test up to Declarations. | The full workflow runs once the runner supports `check`. |
| 3.4 | **Clear a condition workflow** (`clear_condition.json`): find the loan by borrower, open Conditions, mark a given condition satisfied. Needs an `upload` action for the document (request from Person 4), or target a condition that already has a document. | Runs from the test button; the loan's status updates (AL-1002 becomes Clear to close). |
| 3.5 | **UI-change demo.** With **Settings → Simulate a UI change** on, the Bridge workflow must stop at Loan terms with a clear message such as "Couldn't find the field for Loan amount". | Toggle on, run, see a clean stop with nothing submitted; toggle off, run, it works. |
| 3.6 | **Write good descriptions** in each workflow doc (`description` and each param's `description`). The AI routes on these. | Person 1's new test cases for your workflows pass. |

**Must not change:** existing workflow IDs (`add_condition`, `request_draw`) or Acme Lending field IDs, which existing workflows depend on.

**Depends on:** Person 4 for `check` (and `upload` if used).

**Definition of done:** three workflows run from chat end to end (Add a condition, Request a draw, New Bridge loan); the UI-change demo stops cleanly; every new workflow has at least 2 test cases in `prove-ai.mjs`.

## Person 4: Panel and demo

**Goal:** the panel feels finished and trustworthy on stage, and the team has a rehearsed demo with a backup. **Owns:** `widget/steer.js`, demo script, slides, backup video.

| # | Task | Done when |
| --- | --- | --- |
| 4.1 | **New runner actions** (first hour, Person 3 is waiting): `check` (tick or untick a checkbox) and, if time allows, `upload` (attach a generated placeholder file to a file input). | Person 3's Bridge workflow ticks the certification box. |
| 4.2 | **Pop-up gap.** When the app opens a modal dialog, the panel sits behind it and can't be clicked. Make the panel usable (for example, move the panel into the open dialog's layer, or show a small status bar inside the page above the dialog). | During "Add a condition", the panel's Stop button works while the dialog is open. |
| 4.3 | **Typing indicator** while waiting for `/api/chat`, and a disabled Send button. | No double-sends; the user always sees that Steer is working. |
| 4.4 | **Editable preview.** Each value in the preview card can be edited before **Run it**. | Changing the due date in the preview changes what gets filled. |
| 4.5 | **Clearer run view.** Show "Step 6 of 17", the current step highlighted, and a final summary ("Filled 16 steps. Waiting for you to click Submit draw request."). On failure, show the reason in plain words at the top. | A teammate who hasn't seen it before can tell what's happening without help. |
| 4.6 | **Sources look good.** Answers show sources as small cards (document title + quote); long answers are readable. | Policy questions look polished in a screenshot. |
| 4.7 | **Reliable Stop and Clear,** including mid-navigation. | Stop during a draw run halts within one step and nothing more is filled. |
| 4.8 | **Demo script** (5 minutes): 1 policy question, 1 KT question, 1 "I don't know", 1 incomplete request with a follow-up, the Bridge loan run, the UI-change failure. Use Person 2's demo questions. | Rehearsed twice end to end by someone other than the author. |
| 4.9 | **Slides and backup video.** Pitch slides (problem, how Steer differs, demo, architecture, roadmap) and a screen recording of the full demo. | Video saved locally and on a USB drive or shared drive. |

**Must not change:** how the panel reads Contract 1; ask Person 1 before relying on a new field.

**Depends on:** Person 3's Bridge workflow and Person 2's demo questions for 4.8 and 4.9. Everything else can start immediately with the existing workflows.

**Definition of done:** a full rehearsal runs without anyone touching code; the backup video exists.

## Timeline and integration checklist

The longest chain is Person 4's `check` action, then Person 3's Bridge workflow, then the demo rehearsal. Keep that chain moving first.

| When | Everyone | Person 1 | Person 2 | Person 3 | Person 4 |
| --- | --- | --- | --- | --- | --- |
| Hour 1 | Repo set up; agree Contracts 1–3 | Start 1.1 | Agree `Roles:` with P1; start 2.1 | Start 3.1 (pages 1–5) | Ship 4.1 `check` |
| Midday merge | Merge, run checklist | 1.1–1.3 done | 2.1–2.2 done | Bridge runs from test button | 4.2–4.4 done |
| Afternoon |  | 1.4–1.6 | 2.3–2.5 | 3.4–3.6 | 4.5–4.7, start 4.8 |
| Final merge | Feature freeze | 1.7, tests green | Demo questions final | UI-change demo works | Rehearse twice, record video |
| Last hour | Fix only what breaks the demo |  |  |  |  |

### Run after every merge

- [ ] `node prove-ai.mjs` passes (all cases)
- [ ] Policy question: "What's the max loan on a fix and flip, and why did it change?" answers with sources
- [ ] Incomplete request: "Add a title condition to James Carter's loan" asks for the missing details; the follow-up reply produces a preview
- [ ] Add a condition from chat runs and stops at Save condition
- [ ] Request a draw from chat runs 3 pages and stops at Submit draw request; a $15k Kitchen request stops with "only $12,000 remains"
- [ ] New Bridge loan from chat runs 8 pages and stops at Submit loan (once 3.1 lands)

Before each run: **Settings → Reset demo data** in Acme Lending, and **Clear** in the Steer panel.
