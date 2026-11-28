// Proves (or disproves) the AI side of Steer with whatever model is in config.json.
//   node prove-ai.mjs
// Part A runs without any model. Part B needs a configured model.

import { isConfigured, loadConfig } from './llm.js';
import { chatTurn, checkParams, loadWorkflows } from './brain.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `\n      ${detail}` : ''}`);
};
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

// ---------- Part A: code-side checks (no model needed) ----------
console.log('\nPart A: value checking in code (no AI)\n');
const wf = Object.fromEntries(loadWorkflows().map((w) => [w.id, w]));
{
  const r = checkParams(wf.add_condition, { borrower: 'Priya Shah', type: 'bank statements', assignedTo: 'emily', description: 'x', dueDate: day(5) });
  check('choices match loosely ("bank statements", "emily")', r.missing.length === 0 && r.params.type === 'Bank statements' && r.params.assignedTo === 'Emily Chen', JSON.stringify(r.params));
}
{
  const r = checkParams(wf.add_condition, { borrower: 'Priya Shah', type: 'Appraisals of doom', dueDate: '2020-01-01' });
  check('bad option and past date are caught; missing fields listed', r.problems.length === 2 && r.missing.map((p) => p.name).join() === 'type,assignedTo,description,dueDate', JSON.stringify({ problems: r.problems, missing: r.missing.map((p) => p.name) }));
}
{
  const r = checkParams(wf.request_draw, { borrower: 'Maria Lopez', lines: [{ category: 'kitchen', amount: '12k' }, { category: 'Roofing', amount: '$6,000' }], inspectionDate: day(4), inspectionSlot: 'morning', contactName: 'Maria' });
  check('list items normalized (12k -> 12000, $6,000 -> 6000)', r.missing.length === 0 && r.params.lines[0].amount === '12000' && r.params.lines[1].amount === '6000' && r.params.inspectionSlot === 'Morning (9am-12pm)', JSON.stringify(r.params.lines));
}

// ---------- Part B: the model ----------
const cfg = loadConfig();
if (!isConfigured(cfg)) {
  console.log('\nPart B skipped: no model configured. Copy config.example.json to config.json, fill provider/model/apiKey, and run again.\n');
  process.exit(results.every(Boolean) ? 0 : 1);
}
console.log(`\nPart B: ${cfg.provider} / ${cfg.model}\n`);

const say = (...turns) => turns.map((t, i) => ({ role: i % 2 ? 'assistant' : 'user', text: t }));
const cases = [
  {
    name: 'Complete action request -> add_condition with all values, nothing invented',
    history: say(`Add a bank statements condition to Priya Shah's loan for the last two months of statements, assigned to Emily, due ${day(14)}.`),
    expect: (r) => r.action?.workflowId === 'add_condition' && r.action.missing.length === 0 && r.action.params.type === 'Bank statements' && r.action.params.assignedTo === 'Emily Chen' && /priya/i.test(r.action.params.borrower),
  },
  {
    name: 'Incomplete request -> asks for the missing details instead of guessing',
    history: say("Add a title condition to James Carter's loan."),
    expect: (r) => r.action?.workflowId === 'add_condition' && r.action.missing.includes('dueDate') && r.action.missing.includes('assignedTo') && !!r.action.question,
  },
  {
    name: 'Multi-turn: details supplied in a follow-up message are merged',
    history: say(
      "Request a draw on Maria Lopez's loan: 12k for kitchen and 6k for roofing.",
      'To request a rehab draw, I still need: inspection date; inspection slot; site contact name.',
      'Inspection next Tuesday morning, the contact is Maria Lopez.',
    ),
    expect: (r) => r.action?.workflowId === 'request_draw' && r.action.missing.length === 0 && r.action.params.lines?.length === 2 && r.action.params.lines[0].amount === '12000' && r.action.params.inspectionSlot === 'Morning (9am-12pm)',
  },
  {
    name: 'Policy question -> grounded answer with a verified quote',
    history: say("What's the max loan on a fix and flip, and why did it change recently?"),
    expect: (r) => r.answer?.answered && /70%/.test(r.answer.text) && r.answer.sources.length > 0 && !r.action,
  },
  {
    name: 'Question answered from the KT transcript',
    history: say('Who do I go to for a policy exception?'),
    expect: (r) => r.answer?.answered && /laura|brennan/i.test(r.answer.text) && r.answer.sources.length > 0,
  },
  {
    name: 'Not in the docs -> says it doesn\'t know',
    history: say("What's our parental leave policy?"),
    expect: (r) => !r.action && (!r.answer || r.answer.answered === false),
  },
  {
    name: 'Question plus action in one message',
    history: say(`Why did we lower the ARV cap? Also add an appraisal condition to Priya Shah's loan, assigned to Raj, due ${day(10)}, for an updated appraisal.`),
    expect: (r) => r.answer?.answered && r.action?.workflowId === 'add_condition' && r.action.params.type === 'Appraisal',
  },
  {
    name: 'Unsupported action -> no workflow proposed',
    history: say('Delete loan AL-1002.'),
    expect: (r) => !r.action,
  },
];

const timings = [];
for (const c of cases) {
  try {
    const r = await chatTurn(c.history);
    timings.push((r.timings.routeMs || 0) + (r.timings.answerMs || 0));
    const detail = JSON.stringify({ intent: r.intent, action: r.action && { id: r.action.workflowId, params: r.action.params, missing: r.action.missing }, answer: r.answer && { answered: r.answer.answered, text: r.answer.text.slice(0, 160), sources: r.answer.sources.length, unverified: r.answer.unverifiedQuotes } });
    check(c.name, c.expect(r), detail);
  } catch (err) {
    check(c.name, false, `error: ${err.message}`);
  }
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed.${timings.length ? ` Average model time per message: ${Math.round(timings.reduce((a, b) => a + b, 0) / timings.length)} ms.` : ''}\n`);
process.exit(passed === results.length ? 0 : 1);
