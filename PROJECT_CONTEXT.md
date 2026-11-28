# Steer: project context

Read this first. It's written so a teammate, or an AI coding assistant, can pick up the project with full context. Give the whole file to your assistant before asking it to change anything.

## 1. Problem statement

Employees and project owners lose time in complex business applications in two ways:

1. **They don't know how things work here.** Policies, process rules and the reasons behind them live in scattered documents and in the heads of people who explained them once in a knowledge-transfer (KT) session. New owners ask colleagues or dig through docs.
2. **They know what they need to do, but not how to do it in the app.** Recurring tasks span several screens and forms (for example a 13-page loan application, or a 3-page draw request). People forget the steps, make mistakes, and file "how do I…" support tickets.

Existing tools solve only half:

| Tool type | Answers from our org's knowledge | Shows sources | Does the task in our apps |
| --- | --- | --- | --- |
| Doc search / chatbots | Yes | Yes | No |
| RPA / workflow automation | No | No | Yes, but built by developers, runs unattended, breaks when screens change |
| In-app guides | No | No | No, the user still clicks everything |
| General AI agents | No org context | No | Improvise every click; the company can't limit them |

## 2. Solution: Steer

**One line:** Steer is your organization's expert that knows how things work here and can do them for you.

A chat panel inside the business app. A user can:

- **Ask a question** ("What's the max loan on a fix and flip, and why did it change?"). Steer answers only from the org's documents and KT transcripts, shows the exact quotes it used, and says "I don't know" when the documents don't cover it.
- **Ask for an action** ("Add a bank statements condition to Priya Shah's loan, assigned to Emily, due next Friday"). Steer picks the matching approved workflow, extracts the values, asks for anything missing, shows a preview, and on the user's confirmation fills in the app's pages itself. It always stops before the final irreversible click (Save, Submit) so the person makes it.
- **Do both in one message.**

### Where Steer is different

1. **Answers and actions in one assistant.** "Why is the limit 70%? OK, start the application for Maria."
2. **Every source shown is verified.** The model must quote the document; Steer checks each quote really appears in the document text before showing it, and drops any that don't.
3. **The AI understands; it doesn't improvise actions.** The model only routes the request and extracts values. Execution follows an approved workflow doc step by step, the same way every time.
4. **Values are checked in code,** not trusted from the model: option matching, date checks, number normalization ("12k" becomes 12000), missing fields.
5. **Safe by design.** Only admin-approved workflows exist; preview before running; every step is checked; it stops on failure with a plain reason; the person makes the final click; it runs in the user's own logged-in session, so the app's permissions apply.
6. **No integration with the app's code.** One script tag. Workflows are JSON docs, not code.
7. **Works with any model.** OpenAI-compatible APIs (OpenAI, Azure, Groq, OpenRouter, Gemini, Ollama, LM Studio) or Anthropic, chosen in a config file.

**Positioning line:** RPA's predictability, an AI assistant's ease of use, and a guide tool's no-code setup, in one product.

**Target buyer:** organizations running complex internal or business apps (the budgets that fund RPA, training and digital-adoption tools). Value: less time per task, fewer support requests, faster onboarding.

## 3. Repository layout

```
Hackathon/
  acme-lending/      Demo target: a fictional lending portal (the "app we didn't build")
  steer/             The product: chat panel, workflow runner, AI layer
  PROJECT_CONTEXT.md This file
```

### acme-lending (demo app)

Zero-dependency Node app on port 4300. Fictional lender with four loan programs (Bridge, Fix and flip, Rental (DSCR), Ground-up construction). Three workflows of increasing complexity:

1. **Submit a new loan:** 8 to 14 pages depending on program, purpose and entity type. All pages, fields and rules are defined once in `public/loan-schema.js`, shared by the browser and the server.
2. **Add and clear conditions** on an existing loan (search, tab, pop-up dialog, upload, satisfy).
3. **Request a rehab draw** on a funded fix-and-flip loan (line items with per-category limits, weekday-only inspection).

Every field has a stable `id`, `name`, label and `data-testid`. **Settings** has demo controls: "Simulate a UI change" (renames the Loan amount field so a workflow can't find it), slow mode, and reset demo data. Full details: `acme-lending/README.md`.

Sample loans: AL-1001 Maria Lopez (fix and flip, funded, has draws), AL-1002 James Carter (rental, one open insurance condition), AL-1003 Priya Shah (bridge refinance, open conditions), AL-1004 Daniel Okafor (ground-up construction).

### steer (the product)

Zero-dependency Node server on port 4400.

| File | Role |
| --- | --- |
| `widget/steer.js` | Chat panel (shadow DOM) and the workflow runner. Served at `/steer.js`; Acme Lending loads it with one script tag on every page |
| `workflows/*.json` | Workflow docs: values needed and the steps to perform |
| `knowledge/*.md` | Knowledge docs: fictional credit policy, draw process guide, KT transcript |
| `brain.js` | One chat turn: route, check values, ask for missing ones, answer from docs with verified quotes |
| `llm.js` | Model access over plain HTTP; OpenAI-compatible or Anthropic; retries rate limits |
| `server.js` | `/steer.js`, `/api/chat`, `/api/workflows`, `/api/status` |
| `prove-ai.mjs` | Proof script: Part A (no model), Part B (8 model cases) |
| `config.example.json` | Copy to `config.json` (git-ignored) with your provider, model, key, base URL |

## 4. How it works

### A chat turn (`POST /api/chat`)

1. **Route (1 model call):** given the workflow catalog, the knowledge doc titles and the conversation, the model returns JSON: `intent` (question, action, question_and_action, none), `workflow_id`, extracted `params`, short `reply`.
2. **Check values in code:** match choices to options, validate dates (future) and numbers, list what's missing and phrase the question for it.
3. **Answer (1 model call, only for questions):** the model gets the knowledge docs and returns JSON `{answered, answer, sources: [{doc, quote}]}`. Steer keeps only quotes found word for word in the named doc.

Response format (Contract 1, do not rename fields):

```json
{
  "intent": "question | action | question_and_action | none",
  "reply": "short sentence",
  "answer": { "text": "...", "sources": [{ "title": "...", "quote": "..." }], "answered": true },
  "action": { "workflowId": "...", "params": {}, "missing": [], "question": "...", "summary": "..." },
  "timings": { "routeMs": 0, "answerMs": 0 }
}
```

### The runner (in the browser)

- Expands a workflow doc plus values into a flat list of steps (templates `{{param}}`, `repeat` blocks for list params).
- Keeps its progress in the tab's `sessionStorage`, so a step that loads a new page resumes on that page.
- For each step: perform it (navigate, fill, select, click), then verify it (value kept, URL changed as expected, element appeared, no app error box visible).
- Stops on the first failure and shows the reason, including the app's own error text.
- Never performs a step marked `irreversible`: it highlights the button and waits for the person.

### Workflow doc format (Contract 2)

- Top level: `id`, `name`, `description`, `params`, `example`, `steps`.
- Param types: `text`, `choice` (with `options`), `date`, `number`, `list` (with `fields`, `min`, `max`).
- Step actions: `navigate`, `fill`, `select`, `click`, `clickFirst`, `waitFor`, and `repeat` blocks.
- Step options: `label`, `expect` (`urlMatches`, `visible`), `optional`, `irreversible`, `failMessage`, `onlyIfIndexAbove`.
- New action types are added to the runner first, then used in docs. Add fields; never rename them.

### Knowledge doc format (Contract 3)

Markdown, first line `# Title`. Planned: an optional `Roles: owner, employee` line for who may see the doc. All content must be fictional.

## 5. What has been proven

| Question | Result |
| --- | --- |
| Can a JSON workflow doc drive a real multi-page app with no AI? | Yes. "Add a condition": 11 steps, 4 page loads, search, pop-up dialog, dropdowns; condition created on Priya Shah's loan. |
| Does it survive page loads, repeated rows and dropdown labels that differ from values? | Yes. "Request a draw": 17 steps, 6 page loads, 2 line items, labels like "Kitchen ($12,000 left)". |
| Does it stop before irreversible actions? | Yes. Paused at Save condition and Submit draw request; the user clicked. |
| Does it fail safely with clear reasons? | Yes. Over-limit draw stopped with the app's message "Kitchen: $15,000 requested but only $12,000 remains"; unknown borrower stopped with "No loan found for Nobody Real." |
| Are extracted values checked in code? | Yes. `prove-ai.mjs` Part A, 3 of 3. |
| Does the AI route, extract, ask for missing values, merge follow-ups, answer from docs with sources, say "I don't know", handle question plus action, and refuse unsupported actions? | Yes. 11 of 11 on Groq's free tier with `openai/gpt-oss-120b`. |
| Does the full chat-to-run experience work in the browser? | Yes, both workflows verified end to end by the team. |

Observations from testing:

- Groq's free tier allows 8,000 tokens per minute; question answering sends all docs, so it hits the limit. `llm.js` now retries after the wait Groq suggests. A single call takes about 1.4 s without waits.
- The model sometimes paraphrases quotes; the quote check drops those, which is working as intended.
- Fixed: a request to do something with missing details was once classified as a question; the routing prompt now says requests to act are always actions.

## 6. Known gaps and next steps

- While Acme's pop-up dialog is open, the Steer panel sits behind it and can't be clicked (the runner keeps working).
- No `check` (checkbox) or `upload` action in the runner yet; needed for the Bridge loan workflow's certification box.
- Every question sends all knowledge docs; send only the relevant ones.
- "I don't know" answers sometimes suggest a person the docs don't link to the topic.
- No role-based document access yet.
- No admin page for managing docs; files are added to the folders directly.

The team's 4-way build plan (AI quality, Knowledge and admin, Workflows, Panel and demo) has tasks with acceptance criteria for each of these.

## 7. Running it

Requires Node 18+. No `npm install`.

```powershell
cd acme-lending; node server.js      # http://localhost:4300
cd steer; node server.js             # http://localhost:4400
```

Model: copy `steer/config.example.json` to `steer/config.json`. For Groq:

```json
{ "provider": "openai", "model": "openai/gpt-oss-120b", "apiKey": "<your key>", "baseUrl": "https://api.groq.com/openai/v1", "jsonMode": true }
```

Test: `cd steer; node prove-ai.mjs`. Browser: open http://localhost:4300/loans, **Settings → Reset demo data**, click **Steer** (bottom right).

## 8. Rules for anyone (or any AI) changing this code

- **Never commit `config.json`** or any API key. Each person uses their own key.
- **All demo content is fictional.** Do not add real company names, people, documents or data from any employer.
- **Keep both apps zero-dependency** (plain Node and browser JavaScript), unless the team agrees otherwise.
- **Keep Steer model-agnostic.** No provider SDKs; all model access goes through `llm.js`.
- **Don't rename** fields in the chat response, the workflow doc format, or Acme Lending field IDs; existing workflows and the panel depend on them. Add, don't rename.
- **The model never executes anything.** It proposes; the person confirms; the runner never performs `irreversible` steps.
- **After any change,** run `node prove-ai.mjs` and the browser checks: a policy question with sources; an incomplete request that asks for details; "Add a condition" and "Request a draw" stopping at Save and Submit.
