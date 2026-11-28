// Steer's reasoning layer: works with any model through llm.js.
//
// One user message can be:
//   a question   -> answered only from knowledge docs, with quotes verified in code
//   an action    -> mapped to a workflow doc; values checked in code; missing ones asked for
//   both, or none
//
// The model never runs anything. It only proposes; the widget previews and the
// user confirms.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { completeJson } from './llm.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export function loadWorkflows() {
  const dir = path.join(here, 'workflows');
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
}

export function loadKnowledge() {
  const dir = path.join(here, 'knowledge');
  return fs.readdirSync(dir).filter((f) => /\.(md|txt)$/.test(f)).map((f) => {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const title = (text.match(/^#\s+(.+)$/m) || [])[1] || f;
    return { id: f.replace(/\.(md|txt)$/, ''), title, text };
  });
}

const todayInfo = () => {
  const d = new Date();
  return `${d.toISOString().slice(0, 10)} (${d.toLocaleDateString('en-US', { weekday: 'long' })})`;
};

const transcript = (history) => history.map((m) => `${m.role === 'user' ? 'User' : 'Steer'}: ${m.text}`).join('\n');

// ---------- routing ----------

function catalog(workflows) {
  return workflows.map((w) => ({
    id: w.id,
    name: w.name,
    kind: w.kind || 'write',
    description: w.description,
    params: w.params.map((p) => ({
      name: p.name, type: p.type, required: p.required, description: p.description,
      ...(p.options ? { options: p.options } : {}),
      ...(p.fields ? { itemFields: p.fields.map((f) => ({ name: f.name, type: f.type, ...(f.options ? { options: f.options } : {}) })) } : {}),
    })),
  }));
}

export async function route(history, workflows, docs) {
  const system = `You route requests for Steer, an assistant inside the Acme Lending loan portal.
Decide what the user's latest message needs. Use the whole conversation: a later message may supply details for an earlier request.

Workflows you can run:
${JSON.stringify(catalog(workflows), null, 1)}

Knowledge documents available for questions:
${docs.map((d) => `- ${d.title}`).join('\n')}

Reply with only this JSON object:
{"intent": "question" | "action" | "question_and_action" | "none", "workflow_id": "<id, or empty string>", "params": {<name>: <value>}, "reply": "<one short sentence>"}

Rules:
- "action" whenever the user asks you to do something or fetch live data that one of the workflows covers (both write actions like adding conditions or requesting draws, and read actions like getting loan summaries, open conditions, rehab budget, or draw history), even if details are missing. Never turn a request to do something into a question.
- When a request could be a read or a general question (e.g. "What conditions are open on Priya's loan?"), prefer the read workflow, since live data beats documents.
- "question" for questions about policy, process, people or history. "question_and_action" when they ask both.
- params: include only values the user stated or clearly implied anywhere in the conversation. Never invent or guess values; leave unknown ones out.
- choice params: use the exact option text. dates: YYYY-MM-DD, resolved against today. numbers: digits only (12k -> 12000).
- list params: an array of objects with the listed item fields.
- "none" when it's neither: reply briefly with what you can help with.`;

  const user = `Today is ${todayInfo()}.\n\nConversation so far:\n${transcript(history.slice(0, -1)) || '(none)'}\n\nLatest message:\n${history[history.length - 1].text}`;
  const { data, ms } = await completeJson({ system, messages: [{ role: 'user', content: user }], maxTokens: 1200 });
  return { ...data, ms };
}

// ---------- checking extracted values in code ----------

function checkValue(p, raw) {
  const v = raw == null ? '' : String(raw).trim();
  if (!v) return { ok: false };
  if (p.type === 'choice') {
    const match = p.options.find((o) => o.toLowerCase() === v.toLowerCase()) || p.options.find((o) => o.toLowerCase().startsWith(v.toLowerCase()));
    return match ? { ok: true, value: match } : { ok: false, problem: `"${v}" isn't an option for ${p.name}` };
  }
  if (p.type === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return { ok: false, problem: `${p.name} should be a date` };
    if (v <= new Date().toISOString().slice(0, 10)) return { ok: false, problem: `${p.name} must be in the future` };
    return { ok: true, value: v };
  }
  if (p.type === 'number') {
    const k = v.match(/^\$?(\d+(?:\.\d+)?)\s*k$/i);
    const n = k ? Number(k[1]) * 1000 : Number(v.replace(/[$,\s]/g, ''));
    return Number.isFinite(n) && n > 0 ? { ok: true, value: String(Math.round(n)) } : { ok: false, problem: `${p.name} should be a positive number` };
  }
  return { ok: true, value: v };
}

export function checkParams(workflow, params = {}) {
  const clean = {};
  const missing = [];
  const problems = [];
  for (const p of workflow.params) {
    if (p.type === 'list') {
      const items = Array.isArray(params[p.name]) ? params[p.name] : [];
      if (!items.length) {
        if (p.required) missing.push(p);
        continue;
      }
      if (p.max && items.length > p.max) problems.push(`at most ${p.max} ${p.name}`);
      const rows = [];
      items.slice(0, p.max || items.length).forEach((item, i) => {
        const row = {};
        for (const f of p.fields) {
          const r = checkValue(f, item?.[f.name]);
          if (r.ok) row[f.name] = r.value;
          else if (r.problem) problems.push(`item ${i + 1}: ${r.problem}`);
          else if (f.required) problems.push(`item ${i + 1} is missing ${f.name}`);
        }
        rows.push(row);
      });
      clean[p.name] = rows;
      continue;
    }
    const r = checkValue(p, params[p.name]);
    if (r.ok) clean[p.name] = r.value;
    else {
      if (r.problem) problems.push(r.problem);
      if (p.required) missing.push(p);
    }
  }
  return { params: clean, missing, problems };
}

function missingQuestion(workflow, missing, problems) {
  const asks = missing.map((p) => {
    if (p.type === 'choice') return `${p.description || p.name} (${p.options.join(', ')})`;
    if (p.type === 'list') return `${p.description || p.name}`;
    return p.description || p.name;
  });
  const lead = problems.length ? `${problems.map((s) => s[0].toUpperCase() + s.slice(1)).join('. ')}. ` : '';
  return `${lead}To ${workflow.name.toLowerCase()}, I still need: ${asks.join('; ')}.`;
}

// ---------- answering from documents ----------

const normalize = (s) => String(s).toLowerCase().replace(/[“”"’']/g, "'").replace(/\s+/g, ' ').trim();

export async function answer(history, docs) {
  const system = `You answer questions for Acme Lending staff using only the documents provided.
Reply with only this JSON object:
{"answered": true | false, "answer": "<answer, under 120 words>", "sources": [{"doc": "<document id>", "quote": "<a sentence or phrase copied word for word from that document>"}]}

Rules:
- Use only facts in the documents. If they don't contain the answer, set answered to false and say you don't know, naming who might (from the documents) if possible.
- Every fact in the answer must be backed by a quote. Copy quotes exactly; don't paraphrase them.
- 1 to 3 sources.`;

  const docBlock = docs.map((d) => `<document id="${d.id}" title="${d.title}">\n${d.text}\n</document>`).join('\n\n');
  const user = `${docBlock}\n\nConversation so far:\n${transcript(history.slice(0, -1)) || '(none)'}\n\nQuestion:\n${history[history.length - 1].text}`;
  const { data, ms } = await completeJson({ system, messages: [{ role: 'user', content: user }], maxTokens: 1500 });

  // Keep only quotes that really appear in the named document.
  const sources = [];
  for (const s of data.sources || []) {
    const doc = docs.find((d) => d.id === s.doc) || docs.find((d) => normalize(d.text).includes(normalize(s.quote)));
    if (doc && s.quote && normalize(doc.text).includes(normalize(s.quote))) sources.push({ title: doc.title, quote: s.quote });
  }
  const unverified = (data.sources || []).length - sources.length;
  return { answered: !!data.answered, text: data.answer || '', sources, unverifiedQuotes: unverified, ms };
}

// ---------- one chat turn ----------

export async function chatTurn(history) {
  const workflows = loadWorkflows();
  const docs = loadKnowledge();
  const r = await route(history, workflows, docs);
  const out = { intent: r.intent, reply: r.reply, timings: { routeMs: r.ms } };

  if (r.intent === 'question' || r.intent === 'question_and_action') {
    const a = await answer(history, docs);
    out.timings.answerMs = a.ms;
    out.answer = {
      text: a.answered && !a.sources.length ? `${a.text}\n\n(I couldn't verify a source for this, so double-check it.)` : a.text,
      sources: a.sources,
      answered: a.answered,
      unverifiedQuotes: a.unverifiedQuotes,
    };
  }

  if (r.intent === 'action' || r.intent === 'question_and_action') {
    const wf = workflows.find((w) => w.id === r.workflow_id);
    if (wf) {
      const { params, missing, problems } = checkParams(wf, r.params);
      out.action = {
        workflowId: wf.id,
        kind: wf.kind || 'write',
        params,
        missing: missing.map((p) => p.name),
        problems,
        question: missing.length || problems.length ? missingQuestion(wf, missing, problems) : '',
        summary: wf.kind === 'read' ? `Fetching ${wf.name.toLowerCase()}...` : `Here's what I'll do. Check the details, then run it.`,
      };
      if (!missing.length && problems.length) out.action.missing = ['(fix values)'];
    }
  }
  return out;
}
