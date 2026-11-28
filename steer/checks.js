// Checks an application against the written guidelines, per loan program. The formulas run in code
// (never the model), and each result carries the guideline passage it was compared with, found in the
// knowledge docs, so the panel can highlight it. If a guideline text is edited away in the docs, the
// check says so.
//
//   evaluateChecks(programId, params, facts, docs, { today }) -> [{ id, label, status, formula, inputs,
//     result, requirement, message, guideline: { doc, title, section, context, quote } | null }]
//   status: 'pass' | 'fail' | 'unknown' (something needed to check it wasn't in the documents)

const normalize = (s) => String(s).toLowerCase().replace(/[“”"’']/g, "'").replace(/\s+/g, ' ').trim();
const toNum = (v) => { const n = Number(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : null; };
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const money2 = (n) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (n) => (Math.round(n * 1000) / 10) + '%';
const DAY = 86400000;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

// First and last word of a name, ignoring initials and middle names.
function nameKey(name) {
  const comma = String(name).split(',');  // "MEDEGAR, POOJA" -> "POOJA MEDEGAR"
  if (comma.length === 2) name = `${comma[1]} ${comma[0]}`;
  const t = normalize(name).replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length > 1);
  return t.length ? `${t[0]} ${t[t.length - 1]}` : '';
}

// Monthly principal and interest on a fully amortising loan.
const payment = (amount, rate, months) => { const r = rate / 12; return (amount * r) / (1 - Math.pow(1 + r, -months)); };

// Find the guideline line that contains `quote`, with its section heading.
export function findGuideline(docs, quote) {
  const q = normalize(quote);
  for (const d of docs) {
    const lines = d.text.split(/\r?\n/);
    const i = lines.findIndex((l) => normalize(l).includes(q));
    if (i < 0) continue;
    let section = '';
    for (let j = i; j >= 0; j--) if (/^##\s+/.test(lines[j])) { section = lines[j].replace(/^##\s+/, '').trim(); break; }
    const context = lines[i].trim();
    const at = context.toLowerCase().indexOf(quote.toLowerCase());
    return { doc: d.id, title: d.title, section, context, quote: at >= 0 ? context.slice(at, at + quote.length) : context };
  }
  return null;
}

// ---------- rules shared by programs ----------

const creditRule = (min, quote) => ({
  id: 'credit', label: 'Credit score', formula: 'Credit score ≥ program minimum', quote,
  run: (p) => { const s = toNum(p.creditScore); if (s == null) return { need: 'the credit score' };
    return { pass: s >= min, inputs: [['Credit score', String(s)]], result: String(s), requirement: `at least ${min}` }; },
});

const ltpRule = (cap, quote) => ({
  id: 'ltp', label: 'Loan amount vs purchase price', formula: 'Loan amount ÷ Purchase price', quote,
  run: (p) => { const l = toNum(p.loanAmount), pr = toNum(p.purchasePrice); if (l == null || !pr) return { need: 'the loan amount and purchase price' };
    const r = l / pr; return { pass: r <= cap + 1e-9, inputs: [['Loan amount', money(l)], ['Purchase price', money(pr)]], result: pct(r), requirement: `at most ${pct(cap)}` }; },
});

const namesRule = (quote) => ({
  id: 'names', label: 'Name matches across documents', formula: 'Name on every document (first and last name)', quote,
  run: (p, f) => {
    const names = [['Application', p.borrower], ['Photo ID', f.idName], ['Bank statement', f.accountHolder], ['Insurance quote', f.insuredName]].filter(([, v]) => v);
    if (names.length < 2) return { need: 'a photo ID or other document to compare with the application' };
    const keys = new Set(names.map(([, v]) => nameKey(v)));
    return { pass: keys.size === 1, inputs: names.map(([l, v]) => [l, v]), result: keys.size === 1 ? 'all match' : 'names differ', requirement: 'all documents show the same first and last name' };
  },
});

// ---------- Bridge ----------

const BRIDGE = [
  creditRule(620, 'Minimum credit score by program: Bridge 620'),
  ltpRule(0.75, 'Maximum loan amount is 75% of the purchase price'),
  {
    id: 'liquidity', label: 'Borrower liquidity', formula: 'Verified ending balance ÷ Loan amount', quote: 'It must be at least 10% of the loan amount.',
    run: (p, f) => { const b = toNum(f.endingBalance), l = toNum(p.loanAmount); if (b == null || !l) return { need: 'a bank statement with an ending balance' };
      const r = b / l; return { pass: r >= 0.10 - 1e-9, inputs: [['Ending balance', money(b)], ['Loan amount', money(l)]], result: pct(r), requirement: `at least 10% (${money(l * 0.10)})`,
        message: r < 0.10 ? `Short by ${money(l * 0.10 - b)}. Additional statements are needed before closing.` : '' }; },
  },
  {
    id: 'stmtAge', label: 'Bank statement is recent', formula: 'Today − statement end date', quote: 'The bank statement must be dated within the last 60 days.',
    run: (p, f, today) => { if (!isDate(f.statementEndDate)) return { need: 'the statement end date' };
      const days = Math.floor((today - Date.parse(f.statementEndDate)) / DAY);
      return { pass: days >= 0 && days <= 60, inputs: [['Statement end date', f.statementEndDate], ['Today', new Date(today).toISOString().slice(0, 10)]], result: `${days} days old`, requirement: 'within 60 days' }; },
  },
  {
    id: 'exit', label: 'Exit date before maturity', formula: 'Closing date + term (months) = maturity; exit date < maturity', quote: 'the expected exit date must fall before maturity',
    run: (p) => { const term = toNum(p.term);
      if (!isDate(p.closingDate) || !isDate(p.exitDate) || !term) return { need: 'the closing date, term and exit date' };
      const m = new Date(p.closingDate + 'T00:00:00Z'); m.setUTCMonth(m.getUTCMonth() + term);
      const maturity = m.toISOString().slice(0, 10);
      return { pass: p.exitDate > p.closingDate && p.exitDate < maturity, inputs: [['Closing date', p.closingDate], ['Term', `${term} months`], ['Maturity', maturity], ['Exit date', p.exitDate]], result: `exit ${p.exitDate}`, requirement: `before ${maturity}` }; },
  },
  namesRule("The borrower's name on the photo ID, the bank statement and the application must match."),
];

// ---------- Rental (DSCR) ----------

const DSCR = [
  creditRule(660, 'The minimum credit score is 660.'),
  ltpRule(0.80, 'The maximum loan amount is 80% of the purchase price or value.'),
  {
    id: 'dscr', label: 'Debt service coverage (DSCR)', formula: 'Monthly rent ÷ (principal & interest at 7.5% over 30 years + taxes ÷ 12 + insurance ÷ 12 + HOA)',
    quote: 'DSCR must be at least 1.00 for purchases and rate-and-term refinances.',
    run: (p) => {
      const rent = toNum(p.monthlyRent), loan = toNum(p.loanAmount), tax = toNum(p.annualTaxes), ins = toNum(p.annualInsurance), hoa = toNum(p.monthlyHoa) || 0;
      if (rent == null || !loan || tax == null || ins == null) return { need: 'the rent, loan amount, taxes and insurance' };
      const vacant = p.leaseStatus === 'Vacant';
      const counted = vacant ? rent * 0.9 : rent;
      const pi = payment(loan, 0.075, 360), cost = pi + tax / 12 + ins / 12 + hoa, d = counted / cost;
      return {
        pass: d >= 1 - 1e-9,
        inputs: [['Monthly rent counted', money2(counted) + (vacant ? ' (90% of market rent)' : '')], ['Principal & interest', money2(pi)], ['Taxes ÷ 12', money2(tax / 12)], ['Insurance ÷ 12', money2(ins / 12)], ['HOA', money2(hoa)], ['Monthly cost', money2(cost)]],
        result: d.toFixed(2), requirement: 'at least 1.00',
        message: d < 1 ? `Rent of ${money(cost)} a month would be needed to reach 1.00 (it is ${money(counted)}).` : '',
      };
    },
  },
  {
    id: 'leaseActive', label: 'Lease has not expired', formula: 'Lease end date > today (vacant units count at 90% of market rent)', quote: 'leases must not be expired',
    run: (p, f, today) => {
      if (p.leaseStatus === 'Vacant') return { pass: true, inputs: [['Unit status', 'Vacant']], result: 'vacant', requirement: 'counted at 90% of market rent' };
      if (!isDate(p.leaseEnd)) return { need: 'the lease end date' };
      return { pass: Date.parse(p.leaseEnd) > today, inputs: [['Lease end date', p.leaseEnd], ['Today', new Date(today).toISOString().slice(0, 10)]], result: p.leaseEnd, requirement: 'after today' };
    },
  },
  {
    id: 'flCondo', label: 'Property type is eligible', formula: 'Florida condos are not eligible', quote: 'Florida condos are not eligible.',
    run: (p) => { if (!p.state || !p.propertyType) return { need: 'the state and property type' };
      const bad = p.state === 'FL' && p.propertyType === 'Condo';
      return { pass: !bad, inputs: [['State', p.state], ['Property type', p.propertyType]], result: bad ? 'not eligible' : 'eligible', requirement: 'not a Florida condo' }; },
  },
  namesRule("The borrower's name on the photo ID, the insurance quote and the application must match."),
];

const RULESETS = { bridge: BRIDGE, dscr: DSCR };

export function evaluateChecks(programId, params, facts, docs, { today = Date.now() } = {}) {
  return (RULESETS[programId] || []).map((rule) => {
    const r = rule.run(params || {}, facts || {}, today);
    const guideline = findGuideline(docs, rule.quote);
    const base = { id: rule.id, label: rule.label, formula: rule.formula, guideline };
    if (r.need) return { ...base, status: 'unknown', inputs: [], result: '', requirement: '', message: `Can't check yet: needs ${r.need}.` };
    return { ...base, status: r.pass ? 'pass' : 'fail', inputs: r.inputs.map(([label, value]) => ({ label, value })), result: r.result, requirement: r.requirement, message: r.message || '' };
  });
}
