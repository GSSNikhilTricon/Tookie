/* Acme Lending: the single definition of the new-loan application.
 *
 * Used by the browser (wizard, review, loan overview) and by the server
 * (submit validation), so pages and rules can never drift apart.
 *
 * Each step is one page at /loans/new/<key>. Which steps appear depends on
 * earlier answers: loan program, purpose and entity type.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LoanSchema = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- helpers ----------

  const n = (v) => {
    const x = Number(String(v ?? '').replace(/[,$\s%]/g, ''));
    return String(v ?? '').trim() === '' ? NaN : (Number.isFinite(x) ? x : NaN);
  };
  const has = (v) => String(v ?? '').trim() !== '';
  const usd = (x) => '$' + Math.round(x).toLocaleString('en-US');
  const today = () => new Date().toISOString().slice(0, 10);
  const addMonths = (iso, months) => {
    const d = new Date(`${iso}T12:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + months);
    return d.toISOString().slice(0, 10);
  };
  const monthsAgo = (months) => addMonths(today(), -months);
  const sum = (list, fn) => (list || []).reduce((s, x) => s + (fn(x) || 0), 0);

  const prog = (d) => d.program?.loanProgram || '';
  const purpose = (d) => d.program?.purpose || '';
  const isRefi = (d) => purpose(d) === 'Refinance' || purpose(d) === 'Cash-out refinance';
  const isCashOut = (d) => purpose(d) === 'Cash-out refinance';
  const isEntity = (d) => has(d.borrower?.entityType) && d.borrower.entityType !== 'Individual';
  const unitCount = (d) => (d.property?.propertyType === '2-4 unit' ? Math.min(Math.max(n(d.property.units) || 2, 2), 4) : 1);

  const PROGRAMS = {
    Bridge: {
      minCredit: 620,
      terms: ['12', '18', '24'],
      summary: 'Short-term loan to buy or refinance. Up to 75% of value, 12-24 months. Needs an exit plan.',
    },
    'Fix and flip': {
      minCredit: 640,
      terms: ['12', '18', '24'],
      summary: 'Purchase plus renovation. Up to 90% of total cost and 70% of after-repair value, 12-24 months.',
    },
    'Rental (DSCR)': {
      minCredit: 660,
      terms: ['360'],
      summary: '30-year loan sized on rent. Up to 80% of value (75% for cash-out). DSCR 1.00 or higher (1.20 for cash-out).',
    },
    'Ground-up construction': {
      minCredit: 680,
      terms: ['12', '18', '24'],
      summary: 'Land plus new construction. Up to 85% of total project cost, 12-24 months. Needs a licensed builder and plans.',
    },
  };

  const REHAB_CATEGORIES = ['Kitchen', 'Bathrooms', 'Roofing', 'Flooring', 'HVAC', 'Electrical', 'Plumbing', 'Exterior', 'Other'];
  const HARD_COST_CATEGORIES = ['Site work', 'Foundation', 'Framing', 'Roofing', 'Mechanical, electrical, plumbing', 'Interior finishes', 'Exterior', 'Other'];
  const MILESTONES = ['Foundation', 'Framing', 'Dry-in', 'Rough-ins', 'Final completion'];
  const STATES = [
    { value: 'AZ', label: 'Arizona' }, { value: 'CA', label: 'California' }, { value: 'FL', label: 'Florida' },
    { value: 'GA', label: 'Georgia' }, { value: 'IL', label: 'Illinois' }, { value: 'NC', label: 'North Carolina' },
    { value: 'NJ', label: 'New Jersey' }, { value: 'NY', label: 'New York' }, { value: 'OH', label: 'Ohio' },
    { value: 'PA', label: 'Pennsylvania' }, { value: 'TN', label: 'Tennessee' }, { value: 'TX', label: 'Texas' },
  ];
  const YES_NO = ['Yes', 'No'];

  const rehabTotal = (d) => sum(d.rehab?.lines, (l) => n(l.amount));
  const hardTotal = (d) => sum(d.budget?.hardCosts, (l) => n(l.amount));
  const projectTotal = (d) => (n(d.property?.purchasePrice) || 0) + hardTotal(d) + (n(d.budget?.softCosts) || 0) + (n(d.budget?.contingency) || 0);

  const DSCR_RATE = 0.075;
  function dscrFor(d) {
    const units = (d.rentRoll?.units || []).slice(0, unitCount(d));
    const rent = sum(units, (u) => (n(u.monthlyRent) || 0) * (u.leaseStatus === 'Vacant' ? 0.9 : 1));
    const amount = n(d.terms?.loanAmount) || 0;
    const r = DSCR_RATE / 12;
    const pi = amount > 0 ? (amount * r) / (1 - Math.pow(1 + r, -360)) : 0;
    const e = d.expenses || {};
    const payment = pi + (n(e.annualTaxes) || 0) / 12 + (n(e.annualInsurance) || 0) / 12 + (n(e.monthlyHoa) || 0);
    return { rent, payment, dscr: payment > 0 ? rent / payment : 0, min: isCashOut(d) ? 1.2 : 1.0 };
  }

  // Documents required depend on program, purpose, entity type and leases.
  function documentsFor(d) {
    const docs = [
      { key: 'governmentId', label: 'Government-issued ID', required: true },
      { key: 'bankStatements', label: 'Two months of bank statements', required: true },
    ];
    if (isEntity(d)) docs.push({ key: 'entityDocs', label: 'Operating agreement or articles', required: true });
    if (purpose(d) === 'Purchase') docs.push({ key: 'purchaseContract', label: 'Signed purchase contract', required: true });
    if (isRefi(d)) docs.push({ key: 'payoffStatement', label: 'Payoff statement from current lender', required: true });
    if (prog(d) === 'Fix and flip') {
      docs.push({ key: 'scopeOfWork', label: 'Scope of work', required: true });
      docs.push({ key: 'contractorBid', label: 'Contractor bid', required: false });
    }
    if (prog(d) === 'Rental (DSCR)') {
      const leased = (d.rentRoll?.units || []).some((u) => u.leaseStatus === 'Leased');
      docs.push({ key: 'leases', label: 'Current leases', required: leased });
      docs.push({ key: 'insuranceQuote', label: 'Landlord insurance quote', required: true });
    }
    if (prog(d) === 'Ground-up construction') {
      docs.push({ key: 'plans', label: 'Architectural plans', required: true });
      docs.push({ key: 'builderContract', label: 'Signed builder contract', required: true });
      docs.push({ key: 'survey', label: 'Land survey', required: false });
    }
    return docs;
  }

  // ---------- steps ----------
  // Field types: text, email, tel, number, money, date, select, textarea, file,
  // checkbox, readonly, rows (repeating group), computed (live result), info.

  const STEPS = [
    {
      key: 'program',
      label: 'Loan program',
      title: 'Choose a loan program',
      intro: 'The program decides which pages come next and which rules apply.',
      fields: [
        { name: 'loanProgram', label: 'Loan program', type: 'select', options: Object.keys(PROGRAMS), required: true },
        { name: 'purpose', label: 'Loan purpose', type: 'select', options: ['Purchase', 'Refinance', 'Cash-out refinance'], required: true },
        {
          name: 'programSummary', type: 'computed',
          compute: (s) => (PROGRAMS[s.loanProgram] ? PROGRAMS[s.loanProgram].summary : 'Pick a program to see its limits.'),
          tone: () => 'info',
        },
      ],
      validate: (s) => {
        const e = [];
        if (s.loanProgram === 'Ground-up construction' && s.purpose === 'Cash-out refinance') {
          e.push({ field: 'purpose', message: 'Ground-up construction loans can\'t be cash-out refinances.' });
        }
        return e;
      },
    },
    {
      key: 'borrower',
      label: 'Borrower',
      title: 'Borrower details',
      intro: 'Who is borrowing. Entity borrowers add guarantors on the next page.',
      fields: [
        { name: 'borrowerName', label: 'Borrower name', type: 'text', required: true },
        { name: 'entityType', label: 'Entity type', type: 'select', options: ['Individual', 'LLC', 'Corporation', 'Trust'], required: true },
        { name: 'entityName', label: 'Entity name', type: 'text', required: true, full: true, showIf: (s) => has(s.entityType) && s.entityType !== 'Individual' },
        { name: 'email', label: 'Email', type: 'email', required: true },
        { name: 'phone', label: 'Phone', type: 'tel' },
        { name: 'creditScore', label: 'Credit score', type: 'number', min: 300, max: 850, required: true },
        { name: 'citizenship', label: 'Citizenship', type: 'select', options: ['US citizen', 'Permanent resident', 'Foreign national'], required: true },
      ],
      validate: (s, d) => {
        const e = [];
        const p = PROGRAMS[prog(d)];
        if (p && n(s.creditScore) < p.minCredit) e.push({ field: 'creditScore', message: `${prog(d)} loans need a credit score of at least ${p.minCredit} (entered ${s.creditScore}).` });
        if (s.citizenship === 'Foreign national' && prog(d) !== 'Rental (DSCR)') e.push({ field: 'citizenship', message: 'Foreign nationals are only eligible for Rental (DSCR) loans.' });
        return e;
      },
    },
    {
      key: 'guarantors',
      label: 'Guarantors',
      title: 'Guarantors',
      intro: 'Entity borrowers need personal guarantors. Add 1 to 3 people; ownership must total 100%.',
      showIf: isEntity,
      fields: [
        {
          name: 'list', type: 'rows', rowTitle: 'Guarantor', min: 1, max: 3, addLabel: '+ Add guarantor',
          fields: [
            { name: 'name', label: 'name', type: 'text', required: true },
            { name: 'ownership', label: 'ownership (%)', type: 'number', min: 1, max: 100, required: true },
            { name: 'creditScore', label: 'credit score', type: 'number', min: 300, max: 850, required: true },
            { name: 'email', label: 'email', type: 'email' },
          ],
        },
        {
          name: 'ownershipTotal', type: 'computed',
          compute: (s) => `Ownership total: ${sum(s.list, (g) => n(g.ownership))}% of 100%`,
          tone: (s) => (Math.abs(sum(s.list, (g) => n(g.ownership)) - 100) < 0.01 ? 'ok' : 'bad'),
        },
      ],
      validate: (s, d) => {
        const e = [];
        const total = sum(s.list, (g) => n(g.ownership));
        if (Math.abs(total - 100) > 0.01) e.push({ field: 'list', message: `Guarantor ownership adds up to ${total}%; it must total 100%.` });
        const p = PROGRAMS[prog(d)];
        (s.list || []).forEach((g, i) => {
          if (p && n(g.creditScore) < p.minCredit) e.push({ field: `list-${i}-creditScore`, message: `Guarantor ${i + 1} (${g.name}) needs a credit score of at least ${p.minCredit}.` });
        });
        return e;
      },
    },
    {
      key: 'experience',
      label: 'Track record',
      title: 'Track record',
      intro: 'Renovation and construction loans look at past projects. List up to 5 recent ones.',
      showIf: (d) => prog(d) === 'Fix and flip' || prog(d) === 'Ground-up construction',
      fields: [
        { name: 'completedProjects', label: 'Projects completed in the last 3 years', type: 'select', options: ['None', '1-2', '3-5', '6-10', 'More than 10'], required: true },
        {
          name: 'projects', type: 'rows', rowTitle: 'Project', min: 0, max: 5, addLabel: '+ Add project',
          fields: [
            { name: 'address', label: 'address', type: 'text', required: true },
            { name: 'projectType', label: 'type', type: 'select', options: ['Fix and flip', 'Ground-up construction', 'Rental'], required: true },
            { name: 'salePrice', label: 'sale or appraised price (USD)', type: 'money', min: 1, required: true },
            { name: 'completedDate', label: 'completion date', type: 'date', required: true },
          ],
        },
      ],
      validate: (s, d) => {
        const e = [];
        const list = s.projects || [];
        if (s.completedProjects !== 'None' && list.length === 0) e.push({ field: 'projects', message: 'List at least one completed project.' });
        if (prog(d) === 'Ground-up construction') {
          if (list.length < 2) e.push({ field: 'projects', message: 'Ground-up construction needs at least 2 completed projects listed.' });
          else if (!list.some((p) => p.projectType === 'Ground-up construction')) e.push({ field: 'projects', message: 'At least one listed project must be a ground-up construction.' });
        }
        list.forEach((p, i) => {
          if (has(p.completedDate) && p.completedDate > today()) e.push({ field: `projects-${i}-completedDate`, message: `Project ${i + 1} completion date can't be in the future.` });
        });
        return e;
      },
    },
    {
      key: 'property',
      label: 'Property',
      title: 'Property details',
      intro: 'The property that secures the loan.',
      fields: [
        { name: 'address', label: 'Property address', type: 'text', required: true, full: true },
        { name: 'city', label: 'City', type: 'text', required: true },
        { name: 'state', label: 'State', type: 'select', options: STATES, required: true },
        { name: 'zip', label: 'ZIP code', type: 'text', required: true },
        { name: 'propertyType', label: 'Property type', type: 'select', options: ['Single family', '2-4 unit', 'Condo', 'Townhome', 'Vacant land'], required: true },
        { name: 'units', label: 'Number of units', type: 'number', min: 2, max: 4, required: true, showIf: (s) => s.propertyType === '2-4 unit' },
        { name: 'purchasePrice', label: 'Purchase price, or land cost (USD)', type: 'money', min: 1, required: true },
        { name: 'asIsValue', label: 'Current as-is value (USD)', type: 'money', min: 1, required: true },
        { name: 'squareFeet', label: 'Square feet', type: 'number', min: 1, showIf: (s) => s.propertyType !== 'Vacant land' },
        { name: 'yearBuilt', label: 'Year built', type: 'number', min: 1800, max: 2026, showIf: (s) => s.propertyType !== 'Vacant land' },
      ],
      validate: (s, d) => {
        const e = [];
        if (!/^\d{5}$/.test(String(s.zip || ''))) e.push({ field: 'zip', message: 'ZIP code must be 5 digits.' });
        const ground = prog(d) === 'Ground-up construction';
        if (ground && s.propertyType !== 'Vacant land') e.push({ field: 'propertyType', message: 'Ground-up construction must be on vacant land.' });
        if (!ground && s.propertyType === 'Vacant land') e.push({ field: 'propertyType', message: `${prog(d) || 'This program'} loans can't be secured by vacant land.` });
        if (prog(d) === 'Rental (DSCR)' && s.propertyType === 'Condo' && s.state === 'FL') e.push({ field: 'propertyType', message: 'Florida condos aren\'t eligible for Rental (DSCR) loans.' });
        return e;
      },
    },
    {
      key: 'currentFinancing',
      label: 'Current financing',
      title: 'Current financing',
      intro: 'Refinances pay off the existing loan first.',
      showIf: isRefi,
      fields: [
        { name: 'existingLender', label: 'Current lender', type: 'text', required: true },
        { name: 'payoffAmount', label: 'Payoff amount (USD)', type: 'money', min: 1, required: true },
        { name: 'maturityDate', label: 'Current loan maturity date', type: 'date', required: true },
        { name: 'monthlyPayment', label: 'Current monthly payment (USD)', type: 'money', min: 0 },
        { name: 'cashOutAmount', label: 'Cash-out requested (USD)', type: 'money', min: 1, required: true, showIf: (s, d) => isCashOut(d) },
        { name: 'cashOutUse', label: 'Use of cash-out funds', type: 'select', options: ['Buy another property', 'Renovations', 'Business expenses', 'Other'], required: true, showIf: (s, d) => isCashOut(d) },
      ],
      validate: (s, d) => {
        const e = [];
        const value = n(d.property?.asIsValue);
        if (value > 0 && n(s.payoffAmount) >= value) e.push({ field: 'payoffAmount', message: `Payoff ${usd(n(s.payoffAmount))} is at or above the property value (${usd(value)}).` });
        return e;
      },
    },
    {
      key: 'terms',
      label: 'Loan terms',
      title: 'Loan terms',
      intro: 'Amount, term and timing. Allowed terms depend on the program.',
      fields: [
        { name: 'loanAmount', label: 'Loan amount (USD)', type: 'money', min: 1, required: true },
        { name: 'termMonths', label: 'Term', type: 'select', options: [{ value: '12', label: '12 months' }, { value: '18', label: '18 months' }, { value: '24', label: '24 months' }, { value: '360', label: '360 months (30 years)' }], required: true },
        { name: 'rateType', label: 'Rate type', type: 'select', options: ['Fixed', 'Floating'], required: true },
        { name: 'interestOnly', label: 'Interest-only payments', type: 'select', options: YES_NO, required: true },
        { name: 'targetClosingDate', label: 'Target closing date', type: 'date', required: true },
        { name: 'notes', label: 'Notes for the underwriter', type: 'textarea', full: true },
      ],
      validate: (s, d) => {
        const e = [];
        const p = PROGRAMS[prog(d)];
        const amount = n(s.loanAmount);
        if (p && !p.terms.includes(String(s.termMonths))) e.push({ field: 'termMonths', message: `${prog(d)} loans allow terms of ${p.terms.join(', ')} months.` });
        if (has(s.targetClosingDate) && !(s.targetClosingDate > today())) e.push({ field: 'targetClosingDate', message: 'Target closing date must be in the future.' });
        const base = isRefi(d) ? n(d.property?.asIsValue) : n(d.property?.purchasePrice);
        if (prog(d) === 'Bridge' && base > 0 && amount > base * 0.75) e.push({ field: 'loanAmount', message: `Bridge loans are capped at 75% of ${isRefi(d) ? 'value' : 'purchase price'} (max ${usd(base * 0.75)}).` });
        if (prog(d) === 'Rental (DSCR)' && base > 0) {
          const cap = isCashOut(d) ? 0.75 : 0.8;
          if (amount > base * cap) e.push({ field: 'loanAmount', message: `Rental (DSCR) ${isCashOut(d) ? 'cash-out ' : ''}loans are capped at ${cap * 100}% of ${isRefi(d) ? 'value' : 'purchase price'} (max ${usd(base * cap)}).` });
        }
        const payoff = n(d.currentFinancing?.payoffAmount);
        if (isRefi(d) && payoff > 0) {
          const needed = payoff + (isCashOut(d) ? n(d.currentFinancing?.cashOutAmount) || 0 : 0);
          if (amount < needed) e.push({ field: 'loanAmount', message: `Loan amount must cover the ${usd(payoff)} payoff${isCashOut(d) ? ' plus cash-out' : ''} (at least ${usd(needed)}).` });
        }
        return e;
      },
    },

    // ----- Bridge -----
    {
      key: 'exit',
      label: 'Exit strategy',
      title: 'Exit strategy',
      intro: 'Bridge loans are short. Tell us how the loan will be repaid.',
      showIf: (d) => prog(d) === 'Bridge',
      fields: [
        { name: 'exitStrategy', label: 'Exit strategy', type: 'select', options: ['Sell the property', 'Refinance into a long-term loan', 'Lease up, then refinance'], required: true },
        { name: 'exitDate', label: 'Expected exit date', type: 'date', required: true },
        { name: 'exitValue', label: 'Expected value at exit (USD)', type: 'money', min: 1, required: true },
        { name: 'refinanceLender', label: 'Refinance lender, if known', type: 'text', showIf: (s) => String(s.exitStrategy || '').includes('efinance') },
        { name: 'exitNotes', label: 'How you\'ll get there', type: 'textarea', full: true, required: true },
      ],
      validate: (s, d) => {
        const e = [];
        const close = d.terms?.targetClosingDate;
        const term = n(d.terms?.termMonths);
        if (has(close) && has(s.exitDate)) {
          if (s.exitDate <= close) e.push({ field: 'exitDate', message: 'Exit date must be after closing.' });
          else if (term > 0 && s.exitDate > addMonths(close, term)) e.push({ field: 'exitDate', message: `Exit date must be before the loan matures (${addMonths(close, term)}).` });
        }
        if (n(s.exitValue) > 0 && n(d.terms?.loanAmount) > n(s.exitValue)) e.push({ field: 'exitValue', message: 'Expected exit value must be more than the loan amount.' });
        return e;
      },
    },

    // ----- Fix and flip -----
    {
      key: 'rehab',
      label: 'Rehab budget',
      title: 'Rehab budget',
      intro: 'Break the renovation into line items. Total cost (purchase + rehab) sets the loan limit.',
      showIf: (d) => prog(d) === 'Fix and flip',
      fields: [
        {
          name: 'lines', type: 'rows', rowTitle: 'Line', min: 1, max: 8, addLabel: '+ Add line item',
          fields: [
            { name: 'category', label: 'category', type: 'select', options: REHAB_CATEGORIES, required: true },
            { name: 'amount', label: 'amount (USD)', type: 'money', min: 1, required: true },
            { name: 'description', label: 'description', type: 'text' },
          ],
        },
        {
          name: 'rehabTotal', type: 'computed',
          compute: (s, d) => {
            const total = sum(s.lines, (l) => n(l.amount));
            const cost = (n(d.property?.purchasePrice) || 0) + total;
            return `Rehab total ${usd(total)}. Total cost ${usd(cost)}; max loan at 90% of cost: ${usd(cost * 0.9)}.`;
          },
          tone: (s, d) => (n(d.terms?.loanAmount) <= ((n(d.property?.purchasePrice) || 0) + sum(s.lines, (l) => n(l.amount))) * 0.9 ? 'ok' : 'bad'),
        },
      ],
      validate: (s, d) => {
        const e = [];
        const seen = new Set();
        (s.lines || []).forEach((l, i) => {
          if (seen.has(l.category)) e.push({ field: `lines-${i}-category`, message: `${l.category} appears more than once; combine it into one line.` });
          seen.add(l.category);
        });
        const cost = (n(d.property?.purchasePrice) || 0) + sum(s.lines, (l) => n(l.amount));
        if (n(d.terms?.loanAmount) > cost * 0.9) e.push({ field: 'lines', message: `Loan amount ${usd(n(d.terms.loanAmount))} exceeds 90% of total cost (max ${usd(cost * 0.9)}).` });
        return e;
      },
    },
    {
      key: 'scope',
      label: 'Scope and contractor',
      title: 'Scope of work and contractor',
      intro: 'Who does the work, and when.',
      showIf: (d) => prog(d) === 'Fix and flip',
      fields: [
        { name: 'contractorName', label: 'General contractor', type: 'text', required: true },
        { name: 'contractorLicensed', label: 'Contractor is licensed and insured', type: 'select', options: YES_NO, required: true },
        { name: 'permitsRequired', label: 'Permits required', type: 'select', options: YES_NO, required: true },
        { name: 'permitStatus', label: 'Permit status', type: 'select', options: ['Not applied', 'Applied', 'Approved'], required: true, showIf: (s) => s.permitsRequired === 'Yes' },
        { name: 'startDate', label: 'Construction start date', type: 'date', required: true },
        { name: 'durationMonths', label: 'Construction duration (months)', type: 'number', min: 1, max: 18, required: true },
        { name: 'structural', label: 'Includes structural work or additions', type: 'select', options: YES_NO, required: true },
        { name: 'engineerName', label: 'Structural engineer', type: 'text', required: true, showIf: (s) => s.structural === 'Yes' },
      ],
      validate: (s, d) => {
        const e = [];
        if (s.contractorLicensed === 'No') e.push({ field: 'contractorLicensed', message: 'Rehab work must be done by a licensed and insured contractor.' });
        if (s.permitsRequired === 'Yes' && s.permitStatus === 'Not applied') e.push({ field: 'permitStatus', message: 'Apply for permits before submitting.' });
        const close = d.terms?.targetClosingDate;
        if (has(close) && has(s.startDate) && s.startDate < close) e.push({ field: 'startDate', message: 'Construction can\'t start before closing.' });
        const term = n(d.terms?.termMonths);
        if (term > 0 && n(s.durationMonths) > term - 2) e.push({ field: 'durationMonths', message: `Leave at least 2 months to sell: construction can take at most ${term - 2} months on a ${term}-month loan.` });
        return e;
      },
    },
    {
      key: 'arv',
      label: 'After-repair value',
      title: 'After-repair value',
      intro: 'What the property is worth once renovated, backed by 2 or 3 recent comparable sales.',
      showIf: (d) => prog(d) === 'Fix and flip',
      fields: [
        { name: 'arv', label: 'After-repair value (USD)', type: 'money', min: 1, required: true },
        {
          name: 'comps', type: 'rows', rowTitle: 'Comp', min: 2, max: 3, addLabel: '+ Add comparable sale',
          fields: [
            { name: 'address', label: 'address', type: 'text', required: true },
            { name: 'salePrice', label: 'sale price (USD)', type: 'money', min: 1, required: true },
            { name: 'saleDate', label: 'sale date', type: 'date', required: true },
            { name: 'squareFeet', label: 'square feet', type: 'number', min: 1 },
          ],
        },
        {
          name: 'arvCheck', type: 'computed',
          compute: (s, d) => `Max loan at 70% of after-repair value: ${usd((n(s.arv) || 0) * 0.7)}. Requested: ${usd(n(d.terms?.loanAmount) || 0)}.`,
          tone: (s, d) => (n(d.terms?.loanAmount) <= (n(s.arv) || 0) * 0.7 ? 'ok' : 'bad'),
        },
      ],
      validate: (s, d) => {
        const e = [];
        const arv = n(s.arv);
        if (arv > 0 && n(d.terms?.loanAmount) > arv * 0.7) e.push({ field: 'arv', message: `Loan amount exceeds 70% of after-repair value (max ${usd(arv * 0.7)}).` });
        const cost = (n(d.property?.purchasePrice) || 0) + rehabTotal(d);
        if (arv > 0 && arv <= cost) e.push({ field: 'arv', message: `After-repair value ${usd(arv)} must be more than purchase plus rehab (${usd(cost)}).` });
        (s.comps || []).forEach((c, i) => {
          if (has(c.saleDate) && (c.saleDate > today() || c.saleDate < monthsAgo(12))) e.push({ field: `comps-${i}-saleDate`, message: `Comp ${i + 1} must have sold in the last 12 months.` });
        });
        return e;
      },
    },

    // ----- Rental (DSCR) -----
    {
      key: 'rentRoll',
      label: 'Rent roll',
      title: 'Rent roll',
      intro: 'One row per unit. Vacant units count at 90% of market rent.',
      showIf: (d) => prog(d) === 'Rental (DSCR)',
      fields: [
        {
          name: 'units', type: 'rows', rowTitle: 'Unit', count: unitCount,
          fields: [
            { name: 'leaseStatus', label: 'lease status', type: 'select', options: ['Leased', 'Vacant'], required: true },
            { name: 'monthlyRent', label: 'monthly rent, or market rent if vacant (USD)', type: 'money', min: 1, required: true },
            { name: 'leaseEnd', label: 'lease end date', type: 'date', required: true, showIf: (row) => row.leaseStatus === 'Leased' },
            { name: 'bedrooms', label: 'bedrooms', type: 'number', min: 0, max: 10 },
          ],
        },
      ],
      validate: (s) => {
        const e = [];
        (s.units || []).forEach((u, i) => {
          if (u.leaseStatus === 'Leased' && has(u.leaseEnd) && u.leaseEnd <= today()) e.push({ field: `units-${i}-leaseEnd`, message: `Unit ${i + 1} lease has already ended; mark it vacant or update the date.` });
        });
        return e;
      },
    },
    {
      key: 'expenses',
      label: 'Expenses and DSCR',
      title: 'Expenses and DSCR',
      intro: 'Rent has to cover the payment, taxes, insurance and HOA dues.',
      showIf: (d) => prog(d) === 'Rental (DSCR)',
      fields: [
        { name: 'annualTaxes', label: 'Annual property taxes (USD)', type: 'money', min: 0, required: true },
        { name: 'annualInsurance', label: 'Annual insurance (USD)', type: 'money', min: 0, required: true },
        { name: 'monthlyHoa', label: 'Monthly HOA dues (USD)', type: 'money', min: 0 },
        {
          name: 'dscr', type: 'computed',
          compute: (s, d) => {
            const r = dscrFor({ ...d, expenses: s });
            return `Estimated DSCR ${r.dscr.toFixed(2)} (rent ${usd(r.rent)} ÷ payment ${usd(r.payment)} a month). Minimum ${r.min.toFixed(2)}. Assumes 7.5% over 30 years.`;
          },
          tone: (s, d) => { const r = dscrFor({ ...d, expenses: s }); return r.dscr >= r.min ? 'ok' : 'bad'; },
        },
      ],
      validate: (s, d) => {
        const r = dscrFor({ ...d, expenses: s });
        return r.dscr < r.min ? [{ field: 'dscr', message: `DSCR ${r.dscr.toFixed(2)} is below the minimum of ${r.min.toFixed(2)}${isCashOut(d) ? ' for cash-out' : ''}.` }] : [];
      },
    },
    {
      key: 'management',
      label: 'Management',
      title: 'Property management',
      intro: 'Who runs the property day to day.',
      showIf: (d) => prog(d) === 'Rental (DSCR)',
      fields: [
        { name: 'managementType', label: 'Management', type: 'select', options: ['Self-managed', 'Third-party manager'], required: true },
        { name: 'managerCompany', label: 'Management company', type: 'text', required: true, showIf: (s) => s.managementType === 'Third-party manager' },
        { name: 'managerFee', label: 'Management fee (% of rent)', type: 'number', min: 0, max: 20, required: true, showIf: (s) => s.managementType === 'Third-party manager' },
        { name: 'shortTermRental', label: 'Used as a short-term rental', type: 'select', options: YES_NO, required: true },
        { name: 'strPlatform', label: 'Short-term rental platform', type: 'select', options: ['Airbnb', 'Vrbo', 'Both', 'Other'], required: true, showIf: (s) => s.shortTermRental === 'Yes' },
        { name: 'strRevenue', label: 'Last 12 months of short-term rental revenue (USD)', type: 'money', min: 1, required: true, showIf: (s) => s.shortTermRental === 'Yes' },
      ],
      validate: (s, d) => {
        const e = [];
        if (s.shortTermRental === 'Yes' && d.property?.state === 'NY') e.push({ field: 'shortTermRental', message: 'Short-term rentals aren\'t eligible in New York.' });
        if (s.managementType === 'Self-managed' && n(d.property?.units) >= 4) e.push({ field: 'managementType', message: '4-unit properties need a third-party manager.' });
        return e;
      },
    },

    // ----- Ground-up construction -----
    {
      key: 'budget',
      label: 'Construction budget',
      title: 'Construction budget',
      intro: 'Hard costs by category, soft costs (design, permits, fees) and contingency of at least 5% of hard costs.',
      showIf: (d) => prog(d) === 'Ground-up construction',
      fields: [
        {
          name: 'hardCosts', type: 'rows', rowTitle: 'Cost', min: 1, max: 8, addLabel: '+ Add hard cost',
          fields: [
            { name: 'category', label: 'category', type: 'select', options: HARD_COST_CATEGORIES, required: true },
            { name: 'amount', label: 'amount (USD)', type: 'money', min: 1, required: true },
          ],
        },
        { name: 'softCosts', label: 'Soft costs (USD)', type: 'money', min: 0, required: true },
        { name: 'contingency', label: 'Contingency (USD)', type: 'money', min: 0, required: true },
        {
          name: 'budgetTotal', type: 'computed',
          compute: (s, d) => {
            const total = projectTotal({ ...d, budget: s });
            return `Project cost ${usd(total)} (land + hard + soft + contingency). Max loan at 85%: ${usd(total * 0.85)}.`;
          },
          tone: (s, d) => (n(d.terms?.loanAmount) <= projectTotal({ ...d, budget: s }) * 0.85 ? 'ok' : 'bad'),
        },
      ],
      validate: (s, d) => {
        const e = [];
        const seen = new Set();
        (s.hardCosts || []).forEach((l, i) => {
          if (seen.has(l.category)) e.push({ field: `hardCosts-${i}-category`, message: `${l.category} appears more than once; combine it into one line.` });
          seen.add(l.category);
        });
        const hard = sum(s.hardCosts, (l) => n(l.amount));
        if (n(s.contingency) < hard * 0.05) e.push({ field: 'contingency', message: `Contingency must be at least 5% of hard costs (${usd(hard * 0.05)}).` });
        const total = projectTotal({ ...d, budget: s });
        if (n(d.terms?.loanAmount) > total * 0.85) e.push({ field: 'hardCosts', message: `Loan amount exceeds 85% of project cost (max ${usd(total * 0.85)}).` });
        return e;
      },
    },
    {
      key: 'builder',
      label: 'Builder',
      title: 'Builder',
      intro: 'The licensed builder responsible for the project.',
      showIf: (d) => prog(d) === 'Ground-up construction',
      fields: [
        { name: 'builderName', label: 'Builder company', type: 'text', required: true },
        { name: 'licenseNumber', label: 'Builder license number', type: 'text', required: true },
        { name: 'yearsInBusiness', label: 'Years in business', type: 'number', min: 0, required: true },
        { name: 'homesBuilt', label: 'Homes built in the last 5 years', type: 'number', min: 0, required: true },
        { name: 'insuranceExpiry', label: 'Builder\'s risk insurance expiry', type: 'date', required: true },
        { name: 'borrowerIsBuilder', label: 'Borrower is also the builder', type: 'select', options: YES_NO, required: true },
      ],
      validate: (s, d) => {
        const e = [];
        if (n(s.yearsInBusiness) < 2) e.push({ field: 'yearsInBusiness', message: 'Builders need at least 2 years in business.' });
        if (n(s.homesBuilt) < 3) e.push({ field: 'homesBuilt', message: 'Builders need at least 3 homes built in the last 5 years.' });
        const close = d.terms?.targetClosingDate;
        if (has(close) && has(s.insuranceExpiry) && s.insuranceExpiry <= close) e.push({ field: 'insuranceExpiry', message: 'Builder\'s insurance must run past the closing date.' });
        return e;
      },
    },
    {
      key: 'permits',
      label: 'Plans and permits',
      title: 'Plans and permits',
      intro: 'Plans must at least be submitted to the city before closing.',
      showIf: (d) => prog(d) === 'Ground-up construction',
      fields: [
        { name: 'planStatus', label: 'Plan approval status', type: 'select', options: ['Approved', 'Under review', 'Not submitted'], required: true },
        { name: 'permitNumber', label: 'Building permit number', type: 'text', required: true, showIf: (s) => s.planStatus === 'Approved' },
        { name: 'expectedApproval', label: 'Expected approval date', type: 'date', required: true, showIf: (s) => s.planStatus === 'Under review' },
        { name: 'zoningConfirmed', label: 'Zoning allows the planned use', type: 'select', options: YES_NO, required: true },
        { name: 'squareFeetPlanned', label: 'Planned square feet', type: 'number', min: 1, required: true },
        { name: 'utilities', label: 'Utilities available at the lot', type: 'select', options: ['All available', 'Some available', 'None'], required: true },
      ],
      validate: (s, d) => {
        const e = [];
        if (s.planStatus === 'Not submitted') e.push({ field: 'planStatus', message: 'Submit plans to the city before applying.' });
        if (s.zoningConfirmed === 'No') e.push({ field: 'zoningConfirmed', message: 'Zoning must allow the planned use.' });
        const close = d.terms?.targetClosingDate;
        if (s.planStatus === 'Under review' && has(close) && has(s.expectedApproval) && s.expectedApproval > close) e.push({ field: 'expectedApproval', message: 'Plans must be approved before closing.' });
        return e;
      },
    },
    {
      key: 'schedule',
      label: 'Draw schedule',
      title: 'Construction draw schedule',
      intro: 'Funds are released at five milestones. Percentages must total 100% and dates must run in order.',
      showIf: (d) => prog(d) === 'Ground-up construction',
      fields: [
        {
          name: 'milestones', type: 'rows', rowTitle: 'Milestone', count: () => MILESTONES.length,
          fields: [
            { name: 'milestone', label: 'name', type: 'readonly', value: (i) => MILESTONES[i] },
            { name: 'percent', label: 'percent of budget', type: 'number', min: 1, max: 100, required: true },
            { name: 'targetDate', label: 'target date', type: 'date', required: true },
          ],
        },
        {
          name: 'scheduleTotal', type: 'computed',
          compute: (s) => `Milestones total ${sum(s.milestones, (m) => n(m.percent))}% of 100%`,
          tone: (s) => (Math.abs(sum(s.milestones, (m) => n(m.percent)) - 100) < 0.01 ? 'ok' : 'bad'),
        },
      ],
      validate: (s, d) => {
        const e = [];
        const list = s.milestones || [];
        const total = sum(list, (m) => n(m.percent));
        if (Math.abs(total - 100) > 0.01) e.push({ field: 'milestones', message: `Milestones add up to ${total}%; they must total 100%.` });
        const close = d.terms?.targetClosingDate;
        const term = n(d.terms?.termMonths);
        list.forEach((m, i) => {
          if (!has(m.targetDate)) return;
          if (i === 0 && has(close) && m.targetDate <= close) e.push({ field: `milestones-0-targetDate`, message: 'Foundation must be scheduled after closing.' });
          if (i > 0 && has(list[i - 1].targetDate) && m.targetDate <= list[i - 1].targetDate) e.push({ field: `milestones-${i}-targetDate`, message: `${MILESTONES[i]} must come after ${MILESTONES[i - 1]}.` });
        });
        const last = list[list.length - 1]?.targetDate;
        if (has(close) && term > 0 && has(last) && last > addMonths(close, term)) e.push({ field: 'milestones', message: `Final completion must be before the loan matures (${addMonths(close, term)}).` });
        return e;
      },
    },

    // ----- everyone -----
    {
      key: 'documents',
      label: 'Documents',
      title: 'Documents',
      intro: 'The list depends on your program and answers. Attach now, or promise them before closing (they become conditions).',
      fields: (d) => documentsFor(d).flatMap((doc) => [
        {
          name: `${doc.key}Status`, label: `${doc.label}${doc.required ? '' : ' (optional)'}`, type: 'select', required: true,
          options: doc.required ? ['Attached', 'Will provide before closing'] : ['Attached', 'Will provide before closing', 'Not applicable'],
        },
        { name: `${doc.key}File`, label: `${doc.label} file`, type: 'file', required: true, showIf: (s) => s[`${doc.key}Status`] === 'Attached' },
      ]),
    },
    {
      key: 'declarations',
      label: 'Declarations',
      title: 'Declarations',
      intro: 'Answer each question. A "Yes" needs a short explanation.',
      fields: [
        { name: 'bankruptcy', label: 'Bankruptcy in the last 7 years', type: 'select', options: YES_NO, required: true },
        { name: 'bankruptcyExplain', label: 'Explain the bankruptcy', type: 'textarea', required: true, full: true, showIf: (s) => s.bankruptcy === 'Yes' },
        { name: 'foreclosure', label: 'Foreclosure or short sale in the last 7 years', type: 'select', options: YES_NO, required: true },
        { name: 'foreclosureExplain', label: 'Explain the foreclosure or short sale', type: 'textarea', required: true, full: true, showIf: (s) => s.foreclosure === 'Yes' },
        { name: 'litigation', label: 'Party to a pending lawsuit', type: 'select', options: YES_NO, required: true },
        { name: 'litigationExplain', label: 'Explain the lawsuit', type: 'textarea', required: true, full: true, showIf: (s) => s.litigation === 'Yes' },
        { name: 'primaryResidence', label: 'Borrower will live in the property', type: 'select', options: YES_NO, required: true },
        { name: 'certify', label: 'I certify that the information in this application is true and complete', type: 'checkbox', required: true, full: true },
      ],
      validate: (s) => {
        const e = [];
        if (s.primaryResidence === 'Yes') e.push({ field: 'primaryResidence', message: 'These are business-purpose loans; the borrower can\'t live in the property.' });
        if (s.bankruptcy === 'Yes' && s.foreclosure === 'Yes') e.push({ field: 'foreclosure', message: 'Applications with both a bankruptcy and a foreclosure in 7 years need manual review; contact your loan officer.' });
        return e;
      },
    },
    { key: 'review', label: 'Review and submit', title: 'Review and submit', fields: [] },
  ];

  // ---------- engine ----------

  const stepByKey = Object.fromEntries(STEPS.map((s) => [s.key, s]));
  const fieldsOf = (step, d) => (typeof step.fields === 'function' ? step.fields(d) : step.fields);
  const visibleSteps = (d) => STEPS.filter((s) => !s.showIf || s.showIf(d));
  const isShown = (f, sec, d) => !f.showIf || f.showIf(sec || {}, d);
  const rowCount = (f, sec, d) => (f.count ? f.count(d) : (sec?.[f.name] || []).length);
  const isEmpty = (f, v) => (f.type === 'checkbox' ? v !== 'yes' : !has(v));

  function fieldErrors(f, value, label, id) {
    if (isEmpty(f, value)) return f.required ? [{ field: id, message: `${label} is required.` }] : [];
    if (f.type === 'number' || f.type === 'money') {
      const x = n(value);
      if (Number.isNaN(x)) return [{ field: id, message: `${label} must be a number.` }];
      if (f.min != null && x < f.min) return [{ field: id, message: `${label} must be at least ${f.min}.` }];
      if (f.max != null && x > f.max) return [{ field: id, message: `${label} must be at most ${f.max}.` }];
    }
    if (f.type === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(value))) return [{ field: id, message: `${label} must be a valid email.` }];
    if (f.type === 'select' && f.options) {
      const allowed = f.options.map((o) => (typeof o === 'object' ? o.value : o));
      if (!allowed.includes(String(value))) return [{ field: id, message: `${label}: choose one of the listed options.` }];
    }
    return [];
  }

  function validateStep(key, d) {
    const step = stepByKey[key];
    if (!step || key === 'review') return [];
    const sec = d[key] || {};
    let errors = [];
    for (const f of fieldsOf(step, d)) {
      if (f.type === 'computed' || f.type === 'info') continue;
      if (!isShown(f, sec, d)) continue;
      if (f.type === 'rows') {
        const rows = sec[f.name] || [];
        const count = rowCount(f, sec, d);
        if (!f.count && rows.length < (f.min || 0)) errors.push({ field: f.name, message: `Add at least ${f.min} ${f.rowTitle.toLowerCase()}${f.min > 1 ? 's' : ''}.` });
        for (let i = 0; i < count; i++) {
          const row = rows[i] || {};
          for (const rf of f.fields) {
            if (rf.type === 'readonly' || (rf.showIf && !rf.showIf(row, d))) continue;
            errors = errors.concat(fieldErrors(rf, row[rf.name], `${f.rowTitle} ${i + 1} ${rf.label}`, `${f.name}-${i}-${rf.name}`));
          }
        }
        continue;
      }
      errors = errors.concat(fieldErrors(f, sec[f.name], f.label, f.name));
    }
    if (!errors.length && step.validate) errors = errors.concat(step.validate(sec, d) || []);
    return errors.map((e) => ({ ...e, section: key }));
  }

  function validateAll(d) {
    return visibleSteps(d).flatMap((s) => validateStep(s.key, d));
  }

  // Human-readable summary of one step, for review and the loan overview.
  function formatValue(f, v) {
    if (!has(v)) return '';
    if (f.type === 'money') return Number.isNaN(n(v)) ? String(v) : usd(n(v));
    if (f.type === 'checkbox') return v === 'yes' ? 'Yes' : '';
    if (f.type === 'select' && f.options) {
      const o = f.options.find((x) => typeof x === 'object' && x.value === v);
      return o ? o.label : String(v);
    }
    return String(v);
  }

  function summarize(key, d) {
    const step = stepByKey[key];
    const sec = d[key] || {};
    const out = [];
    for (const f of fieldsOf(step, d)) {
      if (f.type === 'info' || !isShown(f, sec, d)) continue;
      if (f.type === 'computed') {
        out.push({ label: 'Check', value: f.compute(sec, d) });
        continue;
      }
      if (f.type === 'rows') {
        const rows = sec[f.name] || [];
        const count = f.count ? f.count(d) : rows.length;
        for (let i = 0; i < count; i++) {
          const row = rows[i] || {};
          const parts = f.fields.filter((rf) => !rf.showIf || rf.showIf(row, d)).map((rf) => (rf.type === 'readonly' ? rf.value(i) : formatValue(rf, row[rf.name]))).filter(Boolean);
          out.push({ label: `${f.rowTitle} ${i + 1}`, value: parts.join(' · ') });
        }
        continue;
      }
      if (f.type === 'file') continue;
      const value = formatValue(f, sec[f.name]);
      const file = f.type === 'select' && f.name.endsWith('Status') ? sec[f.name.replace(/Status$/, 'File')] : '';
      if (value) out.push({ label: f.label, value: file && value === 'Attached' ? `Attached: ${file}` : value });
    }
    return out;
  }

  return {
    STEPS, PROGRAMS, REHAB_CATEGORIES, HARD_COST_CATEGORIES, MILESTONES, STATES,
    stepByKey, fieldsOf, visibleSteps, isShown, rowCount,
    validateStep, validateAll, summarize, documentsFor, dscrFor, unitCount,
    helpers: { n, has, usd, today, addMonths, prog, purpose, isRefi, isEntity },
  };
});
