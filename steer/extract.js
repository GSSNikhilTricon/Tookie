// Document intake: read uploaded documents (application, photo ID, bank statement, lease, ...) for a chosen
// loan program and propose values for that program's workflow params, each with the document and exact quote
// it came from. It also reads a few "document facts" (name on the ID, bank balance, ...) and checks the
// application against the written guidelines. Everything is saved to the local database (store.js).
// Nothing is run or created in the loan app here: the panel shows the result for review, and the person
// approves before the runner starts.
//
// Routes: GET /api/programs, POST /api/extract, GET /api/intakes, GET /api/intakes/:id,
//         POST /api/intakes/:id/approve, POST /api/intakes/:id/cancel
//
// An extract result is Contract 1's `action` object plus add-only fields:
//   { intakeId, programId, workflowId, params, missing, problems, question, summary,
//     evidence: { <param>: { doc, title, quote, status: 'verified' | 'needs_review' } },
//     facts:    { <name>: { label, value, doc, title, quote, status } },
//     checks:   [ see checks.js ] }

import { completeJson, isConfigured } from './llm.js';
import { checkParams, loadWorkflows, loadKnowledge } from './brain.js';
import { evaluateChecks } from './checks.js';
import { pdfToText } from './pdftext.js';
import { FACTS, PROGRAMS, programById, programByWorkflow } from './programs.js';
import { createIntake, getIntake, listIntakes, updateIntake } from './store.js';

const MAX_DOC_CHARS = 30000;
const normalize = (s) => String(s).toLowerCase().replace(/[“”"’']/g, "'").replace(/\s+/g, ' ').trim();

// Numbers written in a quote, e.g. "$480,000" or "75k", as plain numbers.
function numbersIn(text) {
  return [...String(text).matchAll(/\$?(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/gi)].map((m) => Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1));
}

// Does the quote actually support the value? (Choice and date values are normalised from wording, so only the quote is checked.)
function supports(param, value, quote) {
  if (param.type === 'number') {
    const inQuote = numbersIn(quote);
    if (numbersIn(value).some((n) => inQuote.includes(n))) return true;
    return Number(value) === 0 && /\b(no|none|zero|n\/a|not)\b/i.test(quote);  // "There is no HOA" supports 0
  }
  if (param.type === 'text') {
    const q = normalize(quote), v = normalize(value);
    if (q.includes(v)) return true;
    // Long free text (like an exit plan) is usually a summary: accept it when nearly all its words are in the quote.
    const words = v.split(/[^a-z0-9]+/).filter((w) => w.length > 2);
    return words.length >= 6 && words.filter((w) => q.includes(w)).length / words.length >= 0.8;
  }
  return true;
}

const findDoc = (docs, f) => docs.find((d) => d.id === f.doc) || docs.find((d) => f.quote && normalize(d.text).includes(normalize(f.quote)));
const isQuoted = (doc, f) => !!(doc && f.quote && normalize(doc.text).includes(normalize(f.quote)));
const factValues = (facts) => Object.fromEntries(Object.entries(facts || {}).map(([k, v]) => [k, v.value]));

export async function extractFromDocs(docs, workflow, { llm = completeJson, knowledge = [], today, program } = {}) {
  const scalar = workflow.params.filter((p) => p.type !== 'list');
  const factDefs = ((program && program.facts) || []).map((name) => ({ name, ...FACTS[name] }));
  const schema = [...scalar, ...factDefs].map((p) => ({ name: p.name, type: p.type, description: p.description, ...(p.options ? { options: p.options } : {}) }));
  const system = `You read loan documents (applications, photo IDs, bank statements, leases, tax bills, insurance quotes, contracts) and fill in fields for the workflow "${workflow.name}".
Fields:
${JSON.stringify(schema, null, 1)}

Reply with only this JSON object:
{"fields": {"<field name>": {"value": "<value>", "doc": "<document id>", "quote": "<text copied word for word from that document>"}}}

Rules:
- Include a field only if a document states it. Never guess, infer or invent. Leave out anything not stated.
- choice fields: use the exact option text. dates: YYYY-MM-DD. numbers: digits only (12k -> 12000). Annual amounts stay annual, monthly stay monthly, as the field says.
- The quote must be one short phrase or sentence copied exactly from the document that shows the value.`;
  const block = docs.map((d) => `<document id="${d.id}" title="${d.title}">\n${d.text.slice(0, MAX_DOC_CHARS)}\n</document>`).join('\n\n');
  const { data, ms } = await llm({ system, messages: [{ role: 'user', content: block }], maxTokens: 3500 });
  const raw = data.fields || {};

  // Workflow params
  const proposed = {};
  const evidence = {};
  for (const p of scalar) {
    const f = raw[p.name];
    if (!f || f.value == null || String(f.value).trim() === '') continue;
    proposed[p.name] = f.value;
    const doc = findDoc(docs, f);
    evidence[p.name] = { doc: doc ? doc.id : null, title: doc ? doc.title : null, quote: f.quote || '', status: isQuoted(doc, f) && supports(p, f.value, f.quote) ? 'verified' : 'needs_review' };
  }
  // Same code checks as chat: options matched, numbers normalised, dates validated.
  const { params, missing, problems } = checkParams(workflow, proposed);
  for (const name of Object.keys(evidence)) if (!(name in params)) delete evidence[name];

  // Document facts
  const facts = {};
  for (const p of factDefs) {
    const f = raw[p.name];
    if (!f || f.value == null || String(f.value).trim() === '') continue;
    let value = String(f.value).trim();
    if (p.type === 'number') { const n = numbersIn(value)[0]; if (n == null) continue; value = String(n); }
    if (p.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) continue;
    const doc = findDoc(docs, f);
    facts[p.name] = { label: p.label, value, doc: doc ? doc.id : null, title: doc ? doc.title : null, quote: f.quote || '', status: isQuoted(doc, f) && supports(p, value, f.quote) ? 'verified' : 'needs_review' };
  }

  const checks = program ? evaluateChecks(program.id, params, factValues(facts), knowledge, { today }) : [];
  const needsReview = Object.keys(evidence).filter((n) => evidence[n].status === 'needs_review');
  const failed = checks.filter((c) => c.status === 'fail').length;
  return {
    programId: program ? program.id : null,
    workflowId: workflow.id,
    params,
    missing: missing.map((p) => p.name),
    problems,
    question: missing.length ? `I couldn't find these in the documents: ${missing.map((p) => p.description || p.name).join('; ')}.` : '',
    summary: `Read ${docs.length} document${docs.length === 1 ? '' : 's'} for ${program ? program.name : workflow.name}: ${Object.keys(params).length} fields found, ${missing.length} missing${needsReview.length ? `, ${needsReview.length} to double-check` : ''}${failed ? `, ${failed} guideline flag${failed === 1 ? '' : 's'}` : ''}. Review everything, then approve. Nothing is created until you do.`,
    evidence,
    facts,
    checks,
    timings: { extractMs: ms },
  };
}

// ---------- http ----------

const who = (u) => ({ name: (u && u.name) || 'Unknown user', role: (u && u.role) || 'employee' });
const summary = (i) => ({
  id: i.id, programId: i.programId, programName: (programById(i.programId) || {}).name || i.programId,
  borrower: (i.finalParams || i.params || {}).borrower || '', status: i.status,
  flags: (i.checks || []).filter((c) => c.status === 'fail').length, documents: (i.documents || []).length,
  createdAt: i.createdAt, createdBy: i.createdBy, approvedBy: i.approvedBy || null,
});

export async function handleExtract(req, res, url, { sendJson, readJson }) {
  const p = url.pathname;
  if (!(p === '/api/programs' || p === '/api/extract' || p.startsWith('/api/intakes'))) return false;
  try {
    if (p === '/api/programs' && req.method === 'GET') {
      const have = new Set(loadWorkflows().map((w) => w.id));
      sendJson(res, 200, PROGRAMS.map((g) => ({ ...g, available: have.has(g.workflowId) })));
      return true;
    }

    if (p === '/api/intakes' && req.method === 'GET') { sendJson(res, 200, listIntakes().map(summary)); return true; }

    const m = p.match(/^\/api\/intakes\/([A-Za-z0-9-]+)(?:\/(approve|cancel))?$/);
    if (m && req.method === 'GET' && !m[2]) {
      const rec = getIntake(m[1]);
      sendJson(res, rec ? 200 : 404, rec ? { ...rec, intakeId: rec.id, workflowId: rec.workflowId } : { message: `Application ${m[1]} not found.` });
      return true;
    }
    if (m && m[2] === 'cancel' && req.method === 'POST') {
      const body = await readJson(req);
      const rec = updateIntake(m[1], { status: 'cancelled' }, { type: 'cancelled', by: who(body.user) });
      sendJson(res, rec ? 200 : 404, rec ? { ok: true } : { message: `Application ${m[1]} not found.` });
      return true;
    }
    if (m && m[2] === 'approve' && req.method === 'POST') {
      const body = await readJson(req);
      const rec = getIntake(m[1]);
      if (!rec) { sendJson(res, 404, { message: `Application ${m[1]} not found.` }); return true; }
      const wf = loadWorkflows().find((w) => w.id === rec.workflowId);
      if (!wf) { sendJson(res, 404, { message: `Workflow "${rec.workflowId}" doesn't exist.` }); return true; }
      const { params, missing } = checkParams(wf, body.params || {});
      if (missing.length) { sendJson(res, 400, { message: `Still missing: ${missing.map((x) => x.description || x.name).join('; ')}.` }); return true; }
      const checks = evaluateChecks(rec.programId, params, factValues(rec.facts), loadKnowledge());
      const flags = checks.filter((c) => c.status === 'fail');
      if (flags.length && !body.ack) { sendJson(res, 400, { message: `Review the ${flags.length} guideline flag${flags.length === 1 ? '' : 's'} (${flags.map((c) => c.label).join(', ')}) and acknowledge them to approve.` }); return true; }
      const edited = Object.keys(params).filter((k) => String(params[k]) !== String((rec.params || {})[k]));
      const user = who(body.user);
      updateIntake(rec.id, { status: 'approved', finalParams: params, checks, ack: !!body.ack, approvedAt: new Date().toISOString(), approvedBy: user },
        { type: 'approved', by: user, detail: `${edited.length} value${edited.length === 1 ? '' : 's'} edited${edited.length ? ` (${edited.join(', ')})` : ''}; ${flags.length} flag${flags.length === 1 ? '' : 's'} acknowledged${flags.length ? ` (${flags.map((c) => c.id).join(', ')})` : ''}` });
      sendJson(res, 200, { ok: true, params, checks });
      return true;
    }

    if (p === '/api/extract' && req.method === 'POST') {
      if (!isConfigured()) { sendJson(res, 503, { message: "AI isn't connected yet (no model configured in config.json)." }); return true; }
      const body = await readJson(req);
      const program = programById(body.programId) || programByWorkflow(body.workflowId) || programById('bridge');
      const wf = loadWorkflows().find((w) => w.id === program.workflowId);
      if (!wf) { sendJson(res, 404, { message: `The ${program.name} application workflow isn't installed yet.` }); return true; }
      const docs = [];
      for (const [i, f] of (Array.isArray(body.files) ? body.files : []).entries()) {
        if (!f) continue;
        const name = String(f.name || `document-${i + 1}`);
        let text = typeof f.text === 'string' ? f.text : '';
        if (!text && typeof f.base64 === 'string') {
          text = pdfToText(Buffer.from(f.base64, 'base64'));
          if (!text.trim()) { sendJson(res, 422, { message: `I couldn't read any text in ${name}. It may be a scan or photo; scanned documents need OCR, which isn't set up yet.` }); return true; }
        }
        if (!text.trim()) continue;
        docs.push({ id: name.replace(/\.[^.]+$/, ''), name, title: (text.match(/^#\s+(.+)$/m) || [])[1] || name, text });
      }
      if (!docs.length) { sendJson(res, 400, { message: 'Upload at least one document (.pdf, .txt or .md).' }); return true; }
      const result = await extractFromDocs(docs, wf, { knowledge: loadKnowledge(), program });
      const user = who(body.user);
      const rec = createIntake({
        programId: program.id, workflowId: wf.id, createdBy: user,
        documents: docs.map((d) => ({ name: d.name, chars: d.text.length })),
        params: result.params, evidence: result.evidence, facts: result.facts, checks: result.checks,
        missing: result.missing, problems: result.problems, summary: result.summary, question: result.question,
      }, { type: 'created', by: user, detail: `${docs.length} document${docs.length === 1 ? '' : 's'} read for ${program.name}` });
      console.log(`[extract] ${rec.id} ${program.id} docs=${docs.length} found=${Object.keys(result.params).length} missing=${result.missing.length} flags=${result.checks.filter((c) => c.status === 'fail').length} ${result.timings.extractMs}ms`);
      sendJson(res, 200, { ...result, intakeId: rec.id });
      return true;
    }
    sendJson(res, 404, { message: 'Not found' });
  } catch (err) {
    console.error(err);
    sendJson(res, err.status && err.status < 600 ? err.status : 500, { message: err.message || 'Server error' });
  }
  return true;
}
