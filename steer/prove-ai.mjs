// Proves (or disproves) the AI side of Steer with whatever model is in config.json.
//   node prove-ai.mjs
// Part A runs without any model. Part B needs a configured model.

import { friendlyError, isConfigured, loadConfig } from './llm.js';
import { chatTurn, checkParams, filterByRole, loadKnowledge, loadWorkflows, selectRelevantDocs } from './brain.js';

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
{
  const r = checkParams(wf.new_bridge_loan, {
    borrower: 'Sarah Jenkins', email: 'sarah@example.com', creditScore: '720', citizenship: 'us citizen',
    address: '1542 Maple St', city: 'Dallas', state: 'tx', zip: '75201', propertyType: 'single family',
    purchasePrice: '400k', asIsValue: '$400,000', loanAmount: '300k', term: '12', rateType: 'fixed',
    interestOnly: 'yes', closingDate: day(30), exitStrategy: 'sell the property', exitDate: day(300),
    exitValue: '450k', exitPlan: 'Cosmetic updates and sell'
  });
  check('new_bridge_loan: params normalized and validated in code', r.missing.length === 0 && r.params.purchasePrice === '400000' && r.params.loanAmount === '300000' && r.params.state === 'TX' && r.params.rateType === 'Fixed', JSON.stringify(r.params));
}
{
  const r = checkParams(wf.new_bridge_loan, { borrower: 'Sarah Jenkins' });
  check('new_bridge_loan: incomplete request lists missing fields', r.missing.length >= 15 && r.missing.some((p) => p.name === 'loanAmount') && r.missing.some((p) => p.name === 'exitStrategy'), `missing: ${r.missing.length}`);
}
{
  const r = checkParams(wf.clear_condition, { borrower: 'James Carter', conditionId: 'C-2', documentName: 'insurance.pdf' });
  check('clear_condition: params extracted and checked in code', r.missing.length === 0 && r.params.borrower === 'James Carter' && r.params.conditionId === 'C-2', JSON.stringify(r.params));
}
{
  const r = checkParams(wf.clear_condition, { borrower: 'James Carter' });
  check('clear_condition: missing conditionId is caught', r.missing.length === 1 && r.missing[0].name === 'conditionId', JSON.stringify(r.missing.map((p) => p.name)));
}
{
  const r = checkParams(wf.get_loan_summary, { borrower: 'Priya Shah' });
  check('get_loan_summary: borrower param checked', r.missing.length === 0 && r.params.borrower === 'Priya Shah');
}
{
  const r = checkParams(wf.get_open_conditions, { borrower: 'James Carter' });
  check('get_open_conditions: borrower param checked', r.missing.length === 0 && r.params.borrower === 'James Carter');
}
{
  const r = checkParams(wf.get_rehab_budget, { borrower: 'Maria Lopez' });
  check('get_rehab_budget: borrower param checked', r.missing.length === 0 && r.params.borrower === 'Maria Lopez');
}
{
  const r = checkParams(wf.get_draw_history, { borrower: 'Maria Lopez' });
  check('get_draw_history: borrower param checked', r.missing.length === 0 && r.params.borrower === 'Maria Lopez');
}

// ---------- Part B: the model ----------
const cfg = loadConfig();
if (!isConfigured(cfg)) {
  console.log('\nPart B skipped: no model configured. Copy config.example.json to config.json, fill provider/model/apiKey, and run again.\n');
  process.exit(results.every(Boolean) ? 0 : 1);
}
console.log(`\nPart B: ${cfg.provider} / ${cfg.model}\n`);

const say = (...turns) => turns.map((t, i) => ({ role: i % 2 ? 'assistant' : 'user', text: t }));
const readWorkflows = [
  ...loadWorkflows(),
  {
    id: 'get_open_conditions',
    kind: 'read',
    name: 'Get open conditions on a loan',
    description: 'Fetches open underwriting conditions for a borrower loan.',
    params: [
      { name: 'borrower', type: 'text', required: false, description: 'Borrower name (e.g. Priya Shah)' },
      { name: 'loanId', type: 'text', required: false, description: 'Loan ID (e.g. AL-1003)' },
      { name: 'status', type: 'text', required: false, description: 'Condition status filter (e.g. Open)' },
    ],
  },
  {
    id: 'get_rehab_budget',
    kind: 'read',
    name: 'Get remaining rehab budget',
    description: 'Fetches remaining rehab budget by category for a fix-and-flip loan.',
    params: [
      { name: 'borrower', type: 'text', required: false, description: 'Borrower name (e.g. Maria Lopez)' },
      { name: 'loanId', type: 'text', required: false, description: 'Loan ID (e.g. AL-1001)' },
    ],
  },
  {
    id: 'get_loan_summary',
    kind: 'read',
    name: 'Get loan summary',
    description: 'Fetches summary details (program, amount, status) for a loan.',
    params: [
      { name: 'borrower', type: 'text', required: false, description: 'Borrower name' },
      { name: 'loanId', type: 'text', required: false, description: 'Loan ID (e.g. AL-1003)' },
    ],
  },
];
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
    name: 'Not in the docs -> says it doesn\'t know without guessing a person',
    history: say("What's our parental leave policy?"),
    expect: (r) => !r.action && (!r.answer || r.answer.answered === false) && !/laura|brennan/i.test(r.answer?.text || ''),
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
  {
    name: 'Role filter -> employee cannot see owner-only doc',
    history: say('What was the Q3 portfolio delinquency rate?'),
    opts: {
      role: 'employee',
      docs: [
        ...loadKnowledge(),
        { id: 'q3-portfolio', title: 'Q3 portfolio review (confidential)', roles: ['owner'], text: '# Q3 portfolio review (confidential)\nRoles: owner\nDelinquency rate in Q3 was 2.4%.' },
      ],
    },
    expect: (r) => !r.action && (!r.answer || r.answer.answered === false),
  },
  {
    name: 'Conversation memory -> "Do the same for James Carter" reuses prior action values',
    history: say(
      `Add a bank statements condition to Priya Shah's loan for the last two months of statements, assigned to Emily, due ${day(14)}.`,
      "Here's what I'll do. Check the details, then run it.",
      'Do the same for James Carter.',
    ),
    expect: (r) => r.action?.workflowId === 'add_condition' && r.action.kind === 'write' && r.action.missing.length === 0 && /james carter/i.test(r.action.params.borrower) && r.action.params.type === 'Bank statements' && r.action.params.assignedTo === 'Emily Chen',
  },
  {
    name: 'Chat mode read -> live data question prefers read workflow over docs',
    history: say("What conditions are open on Priya Shah's loan?"),
    opts: { workflows: readWorkflows },
    expect: (r) => r.intent === 'action' && r.action?.workflowId === 'get_open_conditions' && r.action.kind === 'read' && /priya/i.test(r.action.params.borrower || ''),
  },
  {
    name: 'Chat mode read -> remaining rehab budget routes with borrower filter',
    history: say("How much rehab budget is left on Maria Lopez's loan?"),
    opts: { workflows: readWorkflows },
    expect: (r) => r.intent === 'action' && r.action?.workflowId === 'get_rehab_budget' && r.action.kind === 'read' && /maria/i.test(r.action.params.borrower || ''),
  },
  {
    name: 'Chat mode read -> loan summary routes with loanId filter',
    history: say('Get loan summary for AL-1003.'),
    opts: { workflows: readWorkflows },
    expect: (r) => r.intent === 'action' && r.action?.workflowId === 'get_loan_summary' && r.action.kind === 'read' && /AL-1003/i.test(r.action.params.loanId || ''),
  },
  {
    name: 'Chat mode -> policy question still goes to docs when read workflows exist',
    history: say("What's the max loan on a fix and flip, and why did it change?"),
    opts: { workflows: readWorkflows },
    expect: (r) => r.intent === 'question' && !r.action && r.answer?.answered && /70%/.test(r.answer.text),
  },
];

const timings = [];
for (const c of cases) {
  try {
    const r = await chatTurn(c.history, c.opts);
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
