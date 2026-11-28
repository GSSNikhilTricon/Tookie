'use strict';

// Acme Lending: a small, zero-dependency loan portal used as the demo target
// for Steer. Run with `node server.js` (Node 18+). No npm install needed.
//
// Three workflows:
//   1. Submit a new loan: 8 to 14 pages depending on loan program, purpose
//      and entity type. Defined in public/loan-schema.js (shared with the browser).
//   2. Add and clear conditions on an existing loan.
//   3. Request a rehab draw on a funded fix-and-flip loan.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const LoanSchema = require('./public/loan-schema.js');

const PORT = Number(process.env.PORT) || 4300;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_FILE = path.join(__dirname, 'data.json');
const DATA_VERSION = 3;

const STEP_KEYS = LoanSchema.STEPS.map((s) => s.key);
const SECTION_KEYS = STEP_KEYS.filter((k) => k !== 'review');
const CONDITION_TYPES = ['Appraisal', 'Title', 'Insurance', 'Entity documents', 'Bank statements', 'Other'];
const USERS = [
  { name: 'Raj Patel', role: 'Underwriter' },
  { name: 'Emily Chen', role: 'Processor' },
  { name: 'Marcus Reed', role: 'Closer' },
];
const INSPECTION_SLOTS = ['Morning (9am-12pm)', 'Afternoon (12pm-3pm)', 'Late afternoon (3pm-6pm)'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};

// ---------- helpers ----------

const toNumber = (v) => {
  const n = Number(String(v ?? '').replace(/[,$\s%]/g, ''));
  return Number.isFinite(n) ? n : NaN;
};
const usd = (n) => '$' + Math.round(n).toLocaleString('en-US');
const today = () => new Date().toISOString().slice(0, 10);
const daysFromNow = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const isWeekend = (iso) => [0, 6].includes(new Date(`${iso}T12:00:00Z`).getUTCDay());
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Remaining rehab budget per category, after draws that weren't rejected.
function remainingByCategory(loan) {
  const remaining = {};
  for (const line of loan.rehab?.lines || []) remaining[line.category] = toNumber(line.amount) || 0;
  for (const draw of loan.draws || []) {
    if (draw.status === 'Rejected') continue;
    for (const line of draw.lines) remaining[line.category] = (remaining[line.category] || 0) - (toNumber(line.amount) || 0);
  }
  return remaining;
}

// Accepts strings, numbers, and nested arrays/objects (section > rows > row > value).
function clean(value, depth = 0) {
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim().slice(0, 1000);
  if (depth >= 3) return undefined;
  if (Array.isArray(value)) return value.slice(0, 12).map((v) => clean(v, depth + 1)).filter((v) => v !== undefined);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const c = clean(v, depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}

const condition = (id, type, description, assignedTo, dueDate, status = 'Open', document = '') => ({
  id, type, description, assignedTo, dueDate, status, document, createdAt: new Date().toISOString(),
});

const attachedDocs = (keys) => Object.fromEntries(keys.flatMap((k) => [[`${k}Status`, 'Attached'], [`${k}File`, `${k}.pdf`]]));
const cleanDeclarations = { bankruptcy: 'No', foreclosure: 'No', litigation: 'No', primaryResidence: 'No', certify: 'yes' };

// ---------- seed data ----------

function seedData() {
  return {
    version: DATA_VERSION,
    settings: { renameLoanAmount: false, slowMode: false },
    nextLoanNumber: 1005,
    drafts: {},
    drawDrafts: {},
    loans: [
      {
        id: 'AL-1001',
        status: 'Funded',
        submittedAt: '2026-10-02T15:04:00.000Z',
        program: { loanProgram: 'Fix and flip', purpose: 'Purchase' },
        borrower: { borrowerName: 'Maria Lopez', entityType: 'LLC', entityName: 'Lopez Holdings LLC', email: 'maria.lopez@example.com', phone: '512-555-0142', creditScore: '742', citizenship: 'US citizen' },
        guarantors: { list: [{ name: 'Maria Lopez', ownership: '100', creditScore: '742', email: 'maria.lopez@example.com' }] },
        experience: {
          completedProjects: '6-10',
          projects: [
            { address: '201 Cedar Ln, Austin TX', projectType: 'Fix and flip', salePrice: '465000', completedDate: '2026-03-14' },
            { address: '88 Ridge Rd, Round Rock TX', projectType: 'Fix and flip', salePrice: '389000', completedDate: '2025-11-02' },
          ],
        },
        property: { address: '418 Pine St', city: 'Austin', state: 'TX', zip: '78704', propertyType: 'Single family', purchasePrice: '420000', asIsValue: '430000', squareFeet: '1850', yearBuilt: '1978' },
        terms: { loanAmount: '300000', termMonths: '12', rateType: 'Fixed', interestOnly: 'Yes', targetClosingDate: '2026-10-30', notes: '' },
        rehab: { lines: [
          { category: 'Kitchen', amount: '25000', description: 'Cabinets, counters, appliances' },
          { category: 'Bathrooms', amount: '10000', description: 'Two full baths' },
          { category: 'Roofing', amount: '15000', description: 'Full replacement' },
          { category: 'Flooring', amount: '10000', description: 'LVP throughout' },
        ] },
        scope: { contractorName: 'Hill Country Builders', contractorLicensed: 'Yes', permitsRequired: 'Yes', permitStatus: 'Approved', startDate: '2026-11-02', durationMonths: '5', structural: 'No' },
        arv: {
          arv: '585000',
          comps: [
            { address: '402 Pine St', salePrice: '579000', saleDate: '2026-08-21', squareFeet: '1820' },
            { address: '1190 Oak Ave', salePrice: '598000', saleDate: '2026-06-03', squareFeet: '1905' },
          ],
        },
        documents: attachedDocs(['governmentId', 'bankStatements', 'entityDocs', 'purchaseContract', 'scopeOfWork', 'contractorBid']),
        declarations: cleanDeclarations,
        conditions: [
          { ...condition('C-1', 'Appraisal', 'As-complete appraisal', 'Raj Patel', '2026-10-16', 'Satisfied', 'appraisal-418-pine.pdf'), createdAt: '2026-10-02T15:04:00.000Z' },
          { ...condition('C-2', 'Title', 'Clear title commitment', 'Emily Chen', '2026-10-23', 'Satisfied', 'title-commitment.pdf'), createdAt: '2026-10-02T15:04:00.000Z' },
        ],
        draws: [
          {
            id: 'D-1',
            status: 'Paid',
            submittedAt: '2026-11-12T16:20:00.000Z',
            lines: [{ category: 'Kitchen', amount: '13000' }, { category: 'Flooring', amount: '4000' }],
            total: '17000',
            inspection: { date: '2026-11-17', slot: 'Morning (9am-12pm)', contactName: 'Maria Lopez', contactPhone: '512-555-0142', photos: ['kitchen-demo.jpg'] },
          },
        ],
      },
      {
        id: 'AL-1002',
        status: 'Approved',
        submittedAt: '2026-11-21T10:30:00.000Z',
        program: { loanProgram: 'Rental (DSCR)', purpose: 'Purchase' },
        borrower: { borrowerName: 'James Carter', entityType: 'Individual', entityName: '', email: 'jcarter@example.com', phone: '', creditScore: '701', citizenship: 'US citizen' },
        property: { address: '77 Harbor Ave', city: 'Tampa', state: 'FL', zip: '33602', propertyType: '2-4 unit', units: '3', purchasePrice: '610000', asIsValue: '640000', squareFeet: '3600', yearBuilt: '1995' },
        terms: { loanAmount: '480000', termMonths: '360', rateType: 'Fixed', interestOnly: 'No', targetClosingDate: daysFromNow(20), notes: '' },
        rentRoll: { units: [
          { leaseStatus: 'Leased', monthlyRent: '1650', leaseEnd: daysFromNow(200), bedrooms: '2' },
          { leaseStatus: 'Leased', monthlyRent: '1600', leaseEnd: daysFromNow(140), bedrooms: '2' },
          { leaseStatus: 'Vacant', monthlyRent: '1700', leaseEnd: '', bedrooms: '2' },
        ] },
        expenses: { annualTaxes: '7200', annualInsurance: '3600', monthlyHoa: '0' },
        management: { managementType: 'Third-party manager', managerCompany: 'Bayside Property Management', managerFee: '8', shortTermRental: 'No' },
        documents: attachedDocs(['governmentId', 'bankStatements', 'purchaseContract', 'leases', 'insuranceQuote']),
        declarations: cleanDeclarations,
        conditions: [
          condition('C-1', 'Title', 'Clear title commitment', 'Emily Chen', daysFromNow(6), 'Satisfied', 'title-77-harbor.pdf'),
          condition('C-2', 'Insurance', 'Landlord policy naming Acme Lending', 'Marcus Reed', daysFromNow(9)),
        ],
        draws: [],
      },
      {
        id: 'AL-1003',
        status: 'Submitted',
        submittedAt: '2026-11-25T18:12:00.000Z',
        program: { loanProgram: 'Bridge', purpose: 'Refinance' },
        borrower: { borrowerName: 'Priya Shah', entityType: 'Corporation', entityName: 'Northgate Homes Inc', email: 'priya@example.com', phone: '', creditScore: '768', citizenship: 'US citizen' },
        guarantors: { list: [
          { name: 'Priya Shah', ownership: '60', creditScore: '768', email: 'priya@example.com' },
          { name: 'Daniel Shah', ownership: '40', creditScore: '731', email: '' },
        ] },
        property: { address: '9 Elm Ct', city: 'Charlotte', state: 'NC', zip: '28202', propertyType: 'Townhome', purchasePrice: '310000', asIsValue: '360000', squareFeet: '1600', yearBuilt: '2004' },
        currentFinancing: { existingLender: 'First Carolina Bank', payoffAmount: '205000', maturityDate: daysFromNow(45), monthlyPayment: '1850' },
        terms: { loanAmount: '255000', termMonths: '18', rateType: 'Floating', interestOnly: 'Yes', targetClosingDate: daysFromNow(30), notes: '' },
        exit: { exitStrategy: 'Sell the property', exitDate: daysFromNow(400), exitValue: '395000', exitNotes: 'Light cosmetic updates, then list in spring.' },
        documents: attachedDocs(['governmentId', 'bankStatements', 'entityDocs', 'payoffStatement']),
        declarations: cleanDeclarations,
        conditions: [
          condition('C-1', 'Appraisal', 'Order and review appraisal', 'Raj Patel', daysFromNow(10)),
          condition('C-2', 'Bank statements', 'Two most recent months for Northgate Homes Inc', 'Emily Chen', daysFromNow(7)),
        ],
        draws: [],
      },
      {
        id: 'AL-1004',
        status: 'Under review',
        submittedAt: '2026-11-26T14:40:00.000Z',
        program: { loanProgram: 'Ground-up construction', purpose: 'Purchase' },
        borrower: { borrowerName: 'Daniel Okafor', entityType: 'LLC', entityName: 'Summit Ridge Homes LLC', email: 'dokafor@example.com', phone: '615-555-0190', creditScore: '735', citizenship: 'Permanent resident' },
        guarantors: { list: [{ name: 'Daniel Okafor', ownership: '100', creditScore: '735', email: 'dokafor@example.com' }] },
        experience: {
          completedProjects: '3-5',
          projects: [
            { address: '14 Birch Way, Franklin TN', projectType: 'Ground-up construction', salePrice: '725000', completedDate: '2026-05-30' },
            { address: '300 Mill St, Nashville TN', projectType: 'Fix and flip', salePrice: '512000', completedDate: '2025-09-12' },
          ],
        },
        property: { address: 'Lot 7, Hawthorne Dr', city: 'Nashville', state: 'TN', zip: '37211', propertyType: 'Vacant land', purchasePrice: '150000', asIsValue: '160000' },
        terms: { loanAmount: '560000', termMonths: '18', rateType: 'Floating', interestOnly: 'Yes', targetClosingDate: daysFromNow(25), notes: '' },
        budget: {
          hardCosts: [
            { category: 'Site work', amount: '35000' }, { category: 'Foundation', amount: '60000' }, { category: 'Framing', amount: '120000' },
            { category: 'Mechanical, electrical, plumbing', amount: '110000' }, { category: 'Interior finishes', amount: '125000' },
          ],
          softCosts: '40000',
          contingency: '25000',
        },
        builder: { builderName: 'Okafor Construction Co', licenseNumber: 'TN-GC-88213', yearsInBusiness: '9', homesBuilt: '14', insuranceExpiry: daysFromNow(300), borrowerIsBuilder: 'No' },
        permits: { planStatus: 'Approved', permitNumber: 'NSH-2026-11872', zoningConfirmed: 'Yes', squareFeetPlanned: '2650', utilities: 'All available' },
        schedule: { milestones: [
          { milestone: 'Foundation', percent: '15', targetDate: daysFromNow(70) },
          { milestone: 'Framing', percent: '25', targetDate: daysFromNow(130) },
          { milestone: 'Dry-in', percent: '20', targetDate: daysFromNow(180) },
          { milestone: 'Rough-ins', percent: '20', targetDate: daysFromNow(240) },
          { milestone: 'Final completion', percent: '20', targetDate: daysFromNow(330) },
        ] },
        documents: attachedDocs(['governmentId', 'bankStatements', 'entityDocs', 'purchaseContract', 'plans', 'builderContract']),
        declarations: cleanDeclarations,
        conditions: [
          condition('C-1', 'Appraisal', 'As-complete appraisal based on plans', 'Raj Patel', daysFromNow(12)),
          condition('C-2', 'Other', 'Builder approval', 'Raj Patel', daysFromNow(8), 'Satisfied', 'builder-package.pdf'),
          condition('C-3', 'Title', 'Clear title commitment', 'Emily Chen', daysFromNow(15)),
        ],
        draws: [],
      },
    ],
  };
}

function loadData() {
  try {
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (data.version === DATA_VERSION) return data;
  } catch {
    // fall through to seed
  }
  return seedData();
}

let db = loadData();

function persist() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
}

// ---------- flow 1: new loan ----------

function createLoanFromDraft(d) {
  const visible = LoanSchema.visibleSteps(d).map((s) => s.key).filter((k) => k !== 'review');
  const program = d.program.loanProgram;
  const due = (days) => daysFromNow(days);
  const conditions = [];
  const add = (type, description, assignedTo, days) => conditions.push(condition(`C-${conditions.length + 1}`, type, description, assignedTo, due(days)));

  add('Appraisal', program === 'Ground-up construction' || program === 'Fix and flip' ? 'As-complete appraisal' : 'Order and review appraisal', 'Raj Patel', 14);
  add('Title', 'Clear title commitment', 'Emily Chen', 21);
  if (program === 'Bridge') add('Other', 'Confirm exit strategy', 'Raj Patel', 10);
  if (program === 'Fix and flip') add('Other', 'Review scope of work and contractor', 'Raj Patel', 10);
  if (program === 'Rental (DSCR)') add('Insurance', 'Landlord policy naming Acme Lending', 'Marcus Reed', 18);
  if (program === 'Ground-up construction') {
    add('Other', 'Builder approval', 'Raj Patel', 10);
    add('Other', 'Plan and permit review', 'Emily Chen', 12);
  }
  // Documents promised for later become conditions.
  for (const doc of LoanSchema.documentsFor(d)) {
    if (d.documents?.[`${doc.key}Status`] !== 'Will provide before closing') continue;
    const type = doc.key === 'bankStatements' ? 'Bank statements' : doc.key === 'entityDocs' ? 'Entity documents' : doc.key === 'insuranceQuote' ? 'Insurance' : 'Other';
    add(type, `Provide ${doc.label.toLowerCase()}`, 'Emily Chen', 10);
  }

  const loan = { id: `AL-${db.nextLoanNumber++}`, status: 'Submitted', submittedAt: new Date().toISOString() };
  for (const key of visible) loan[key] = d[key];
  loan.conditions = conditions;
  loan.draws = [];
  db.loans.push(loan);
  return loan;
}

// ---------- flow 2: conditions ----------

function validateCondition(body) {
  const errors = [];
  if (!CONDITION_TYPES.includes(body.type)) errors.push({ field: 'type', message: 'Choose a condition type.' });
  if (!String(body.description || '').trim()) errors.push({ field: 'description', message: 'Description is required.' });
  if (!USERS.some((u) => u.name === body.assignedTo)) errors.push({ field: 'assignedTo', message: 'Choose who the condition is assigned to.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.dueDate || ''))) errors.push({ field: 'dueDate', message: 'Due date is required.' });
  else if (!(body.dueDate > today())) errors.push({ field: 'dueDate', message: 'Due date must be in the future.' });
  return errors;
}

function refreshLoanStatus(loan) {
  if (!['Funded', 'Clear to close'].includes(loan.status) && loan.conditions.length && loan.conditions.every((c) => c.status === 'Satisfied')) {
    loan.status = 'Clear to close';
  } else if (loan.status === 'Clear to close' && loan.conditions.some((c) => c.status !== 'Satisfied')) {
    loan.status = 'Under review';
  }
}

// ---------- flow 3: draws ----------

function validateDraw(loan, draft) {
  const errors = [];
  const add = (section, field, message) => errors.push({ section, field, message });
  const remaining = remainingByCategory(loan);
  const lines = (draft.lines || []).filter((l) => l && (l.category || l.amount));

  if (!lines.length) add('lines', 'lines', 'Add at least one line item to the draw.');
  const seen = new Set();
  let total = 0;
  lines.forEach((l, i) => {
    const amt = toNumber(l.amount);
    if (!(l.category in remaining)) {
      add('lines', `category-${i}`, `Line ${i + 1} needs a category from this loan's rehab budget.`);
      return;
    }
    if (seen.has(l.category)) add('lines', `category-${i}`, `${l.category} appears more than once; combine it into one line.`);
    seen.add(l.category);
    if (!(amt > 0)) add('lines', `amount-${i}`, `${l.category} needs an amount above $0.`);
    else if (amt > remaining[l.category]) add('lines', `amount-${i}`, `${l.category}: ${usd(amt)} requested but only ${usd(Math.max(remaining[l.category], 0))} remains.`);
    total += amt || 0;
  });
  const undrawn = Object.values(remaining).reduce((a, b) => a + Math.max(b, 0), 0);
  if (total > undrawn) add('lines', 'total', `Draw total ${usd(total)} exceeds the undrawn rehab balance of ${usd(undrawn)}.`);

  const ins = draft.inspection || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ins.date || ''))) add('inspection', 'date', 'Inspection date is required.');
  else if (!(ins.date > today())) add('inspection', 'date', 'Inspection date must be in the future.');
  else if (isWeekend(ins.date)) add('inspection', 'date', "Inspections can't be scheduled on weekends.");
  if (!INSPECTION_SLOTS.includes(ins.slot)) add('inspection', 'slot', 'Choose an inspection time slot.');
  if (!String(ins.contactName || '').trim()) add('inspection', 'contactName', 'Site contact name is required.');

  return errors;
}

// ---------- HTTP helpers ----------

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

function serveFile(res, filePath) {
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep)) return sendText(res, 403, 'Forbidden');
  fs.readFile(resolved, (err, content) => {
    if (err) return sendText(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(resolved)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(content);
  });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

function pageFor(p) {
  if (p === '/' || p === '/loans') return 'dashboard.html';
  if (p === '/settings') return 'settings.html';
  const m = p.match(/^\/loans\/new\/([A-Za-z]+)$/);
  if (m && STEP_KEYS.includes(m[1])) return 'wizard.html';
  if (p === '/loans/new') return 'wizard.html';
  if (/^\/loans\/AL-\d+$/.test(p)) return 'loan.html';
  if (/^\/loans\/AL-\d+\/conditions$/.test(p)) return 'conditions.html';
  if (/^\/loans\/AL-\d+\/draws$/.test(p)) return 'draws.html';
  if (/^\/loans\/AL-\d+\/draws\/new\/(lines|inspection|review)$/.test(p)) return 'draw.html';
  return null;
}

// ---------- API ----------

async function handleApi(req, res, pathname) {
  const method = req.method;
  let m;

  if (pathname === '/api/meta' && method === 'GET') {
    return sendJson(res, 200, { users: USERS, conditionTypes: CONDITION_TYPES, inspectionSlots: INSPECTION_SLOTS });
  }

  // loans
  if (pathname === '/api/loans' && method === 'GET') {
    return sendJson(res, 200, [...db.loans].sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)));
  }
  if ((m = pathname.match(/^\/api\/loans\/(AL-\d+)$/)) && method === 'GET') {
    const loan = db.loans.find((l) => l.id === m[1]);
    if (!loan) return sendJson(res, 404, { message: 'Loan not found.' });
    return sendJson(res, 200, { ...loan, remaining: remainingByCategory(loan) });
  }

  // flow 1: loan drafts
  if (pathname === '/api/drafts' && method === 'POST') {
    const id = crypto.randomUUID().slice(0, 8);
    db.drafts[id] = { id, createdAt: new Date().toISOString() };
    persist();
    return sendJson(res, 201, db.drafts[id]);
  }
  if ((m = pathname.match(/^\/api\/drafts\/([\w-]+)\/submit$/)) && method === 'POST') {
    const draft = db.drafts[m[1]];
    if (!draft) return sendJson(res, 404, { message: 'Draft not found. Start a new loan.' });
    const errors = LoanSchema.validateAll(draft);
    if (errors.length) return sendJson(res, 422, { message: 'Please fix the issues below before submitting.', errors });
    const loan = createLoanFromDraft(draft);
    delete db.drafts[draft.id];
    persist();
    return sendJson(res, 201, loan);
  }
  if ((m = pathname.match(/^\/api\/drafts\/([\w-]+)$/))) {
    const draft = db.drafts[m[1]];
    if (!draft) return sendJson(res, 404, { message: 'Draft not found. Start a new loan.' });
    if (method === 'GET') return sendJson(res, 200, draft);
    if (method === 'PUT') {
      const body = await readJson(req);
      for (const key of SECTION_KEYS) {
        if (!(key in body)) continue;
        const value = clean(body[key]);
        if (value && typeof value === 'object' && !Array.isArray(value)) draft[key] = value;
      }
      persist();
      return sendJson(res, 200, draft);
    }
  }

  // flow 2: conditions
  if ((m = pathname.match(/^\/api\/loans\/(AL-\d+)\/conditions$/)) && method === 'POST') {
    const loan = db.loans.find((l) => l.id === m[1]);
    if (!loan) return sendJson(res, 404, { message: 'Loan not found.' });
    const body = clean(await readJson(req)) || {};
    const errors = validateCondition(body);
    if (errors.length) return sendJson(res, 422, { message: 'Please fix the condition details.', errors });
    const added = condition(`C-${loan.conditions.length + 1}`, body.type, body.description, body.assignedTo, body.dueDate);
    loan.conditions.push(added);
    refreshLoanStatus(loan);
    persist();
    return sendJson(res, 201, { condition: added, loanStatus: loan.status });
  }
  if ((m = pathname.match(/^\/api\/loans\/(AL-\d+)\/conditions\/(C-\d+)\/(document|satisfy)$/)) && method === 'POST') {
    const loan = db.loans.find((l) => l.id === m[1]);
    const cond = loan?.conditions.find((c) => c.id === m[2]);
    if (!cond) return sendJson(res, 404, { message: 'Condition not found.' });
    if (m[3] === 'document') {
      const body = clean(await readJson(req)) || {};
      if (!String(body.fileName || '').trim()) return sendJson(res, 422, { message: 'Choose a file to upload.' });
      cond.document = body.fileName;
    } else {
      if (!cond.document) return sendJson(res, 422, { message: `Upload a document before marking ${cond.id} satisfied.` });
      cond.status = 'Satisfied';
      cond.satisfiedAt = new Date().toISOString();
    }
    refreshLoanStatus(loan);
    persist();
    return sendJson(res, 200, { condition: cond, loanStatus: loan.status });
  }

  // flow 3: draws
  if ((m = pathname.match(/^\/api\/loans\/(AL-\d+)\/draw-drafts$/)) && method === 'POST') {
    const loan = db.loans.find((l) => l.id === m[1]);
    if (!loan) return sendJson(res, 404, { message: 'Loan not found.' });
    if (loan.program.loanProgram !== 'Fix and flip' || loan.status !== 'Funded') {
      return sendJson(res, 409, { message: 'Draws are only available on funded fix and flip loans.' });
    }
    const id = crypto.randomUUID().slice(0, 8);
    db.drawDrafts[id] = { id, loanId: loan.id, lines: [], inspection: {} };
    persist();
    return sendJson(res, 201, db.drawDrafts[id]);
  }
  if ((m = pathname.match(/^\/api\/draw-drafts\/([\w-]+)\/submit$/)) && method === 'POST') {
    const draft = db.drawDrafts[m[1]];
    const loan = draft && db.loans.find((l) => l.id === draft.loanId);
    if (!draft || !loan) return sendJson(res, 404, { message: 'Draw request not found. Start a new one.' });
    const errors = validateDraw(loan, draft);
    if (errors.length) return sendJson(res, 422, { message: 'Please fix the issues below before submitting.', errors });
    const lines = draft.lines.filter((l) => l && l.category).map((l) => ({ category: l.category, amount: String(toNumber(l.amount)) }));
    const draw = {
      id: `D-${loan.draws.length + 1}`,
      status: 'Pending approval',
      submittedAt: new Date().toISOString(),
      lines,
      total: String(lines.reduce((s, l) => s + toNumber(l.amount), 0)),
      inspection: draft.inspection,
    };
    loan.draws.push(draw);
    delete db.drawDrafts[draft.id];
    persist();
    return sendJson(res, 201, draw);
  }
  if ((m = pathname.match(/^\/api\/draw-drafts\/([\w-]+)$/))) {
    const draft = db.drawDrafts[m[1]];
    if (!draft) return sendJson(res, 404, { message: 'Draw request not found. Start a new one.' });
    if (method === 'GET') return sendJson(res, 200, draft);
    if (method === 'PUT') {
      const body = clean(await readJson(req)) || {};
      if (Array.isArray(body.lines)) draft.lines = body.lines;
      if (body.inspection && typeof body.inspection === 'object') draft.inspection = { ...draft.inspection, ...body.inspection };
      persist();
      return sendJson(res, 200, draft);
    }
  }

  // settings
  if (pathname === '/api/settings') {
    if (method === 'GET') return sendJson(res, 200, db.settings);
    if (method === 'PUT') {
      const body = await readJson(req);
      for (const key of Object.keys(db.settings)) {
        if (typeof body[key] === 'boolean') db.settings[key] = body[key];
      }
      persist();
      return sendJson(res, 200, db.settings);
    }
  }
  if (pathname === '/api/reset' && method === 'POST') {
    db = seedData();
    persist();
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { message: 'Unknown API route.' });
}

// ---------- server ----------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  try {
    if (pathname.startsWith('/api/')) {
      if (db.settings.slowMode) await delay(1500);
      return await handleApi(req, res, pathname);
    }
    if (pathname.startsWith('/static/')) {
      return serveFile(res, path.join(PUBLIC_DIR, pathname.slice('/static/'.length)));
    }
    const page = pageFor(pathname);
    if (page) return serveFile(res, path.join(PUBLIC_DIR, page));
    return sendText(res, 404, 'Not found');
  } catch (err) {
    console.error(err);
    return sendJson(res, 500, { message: 'Something went wrong on the server.' });
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Acme Lending may already be running at http://localhost:${PORT}.`);
    console.error('Stop the other process, or pick another port:  $env:PORT=5000; node server.js');
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, () => {
  console.log(`Acme Lending running at http://localhost:${PORT}`);
});
