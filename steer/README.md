# Steer (proof of concept)

Steer is an assistant inside a business app. It answers questions from the organization's documents (policies, process guides, KT transcripts) and carries out tasks in the app from workflow docs. It works with any model: OpenAI-compatible APIs (OpenAI, Azure, Groq, OpenRouter, Gemini, Ollama, LM Studio...) or Anthropic.

This is a proof of concept. Its job is to answer "will this work?" before building the full product.

## What's proven so far

| Question | Status | Evidence |
| --- | --- | --- |
| Can a JSON workflow doc drive a real multi-page app with no AI? | **Proven** | "Add a condition": 11 steps, 4 page loads, search, a pop-up dialog, dropdowns. Condition C-3 created on Priya Shah's loan. |
| Does it survive page loads, repeated rows and dropdown labels that differ from values? | **Proven** | "Request a draw": 17 steps, 6 page loads, 2 line items, category labels like "Kitchen ($12,000 left)". |
| Does it stop before irreversible actions? | **Proven** | Both workflows paused at Save / Submit, highlighted the button, and waited for the person to click. |
| Does it stop safely and explain failures? | **Proven** | Over-limit draw stopped at "Continue to inspection" with the app's own message ("Kitchen: $15,000 requested but only $12,000 remains"). Unknown borrower stopped at "No loan found for Nobody Real." |
| Are extracted values checked in code, not trusted from the model? | **Proven** | `node prove-ai.mjs` Part A: option matching, past dates, "12k" to 12000. |
| Can a model route requests, extract values and ask for missing ones? | **Ready to test** | `prove-ai.mjs` Part B: 8 cases. Needs a model in `config.json`. |
| Can it answer from docs with real sources, and say "I don't know"? | **Ready to test** | Same script. Every quote the model cites is checked against the document text before it's shown. |

Known gap: while the app's own pop-up dialog is open, the Steer panel sits behind it and can't be clicked (the runner keeps working).

## Run it

Requires Node 18+. No `npm install`; there are no dependencies.

1. Start Acme Lending (the demo app), which loads the Steer widget with one script tag:

   ```powershell
   cd ..\acme-lending; node server.js
   ```

2. Start Steer:

   ```powershell
   node server.js
   ```

3. Open http://localhost:4300/loans and click **Steer** (bottom right).
   - Without a model: open **Test a workflow (no AI needed)**, click **Preview**, then **Run it**.
   - With a model: type requests or questions in the chat.

## Connect a model

Copy `config.example.json` to `config.json` and fill in `provider`, `model`, `apiKey` and `baseUrl` (examples inside). `config.json` is git-ignored. Then:

```powershell
node prove-ai.mjs
```

## How it works

| File | Role |
| --- | --- |
| `workflows/*.json` | Workflow docs: values needed (with types and options) and steps (navigate, fill, select, click, waitFor, repeat), each with an optional check (`expect`) and `irreversible` flag |
| `knowledge/*.md` | Knowledge docs: fictional credit policy, draw process guide, KT transcript |
| `widget/steer.js` | Chat panel and runner, served at `/steer.js`. Progress is kept in the tab's session storage so runs continue across page loads |
| `brain.js` | One chat turn: route the message (question / action / both / none); for actions, check values in code and ask for what's missing; for questions, answer only from the docs with verified quotes |
| `llm.js` | Model access over plain HTTP: OpenAI-compatible or Anthropic |
| `server.js` | Serves the widget and `/api/chat`, `/api/workflows`, `/api/status` |
| `prove-ai.mjs` | Proof script: Part A (no model), Part B (8 model cases) |

The model never runs anything. It proposes a workflow with values; the panel shows a preview; the person clicks **Run it**; the runner stops before the final irreversible click.


## Document intake (upload documents, get a loan application)

In the panel, click **Upload** (or drop files) and pick an application, a photo ID, a bank statement and a purchase contract (`.pdf`, `.txt` or `.md`). Steer reads them, fills the Bridge loan application, shows where each value came from, and checks it against the written guidelines (formulas and the highlighted guideline passage are shown for every check). Nothing is created until you approve, and the runner still stops before Submit. Dummy documents are in `samples/pooja-medegar/` (use `03-` for a flagged run, `03b-` for a clean one).

PDF text is read locally by `pdftext.js` (no cloud, no dependencies). It handles text-based PDFs; scans and photos need OCR, which isn't set up yet.

## Run fully local (no documents leave your machine)

Install [Ollama](https://ollama.com), then `ollama pull qwen2.5:14b-instruct` (or `llama3.1:8b` on a smaller machine). Put this in `config.json`:

```json
{ "provider": "openai", "model": "qwen2.5:14b-instruct", "apiKey": "", "baseUrl": "http://localhost:11434/v1", "jsonMode": true }
```

Everything else is unchanged. Smaller models read documents less reliably, so review the "Check this" badges.
