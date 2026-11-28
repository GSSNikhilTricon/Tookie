// Loan programs Steer can take documents for. Each one points at a workflow doc (the app pages to fill),
// says which supporting documents to upload, and which "document facts" to read for its guideline checks.

export const FACTS = {
  idName: { type: 'text', label: 'Name on photo ID', description: 'Full name printed on a government photo ID document' },
  accountHolder: { type: 'text', label: 'Bank account holder', description: 'Account holder name on a bank statement' },
  bankName: { type: 'text', label: 'Bank', description: 'Name of the bank on a bank statement' },
  statementEndDate: { type: 'date', label: 'Statement end date', description: 'End date of the bank statement period, YYYY-MM-DD' },
  endingBalance: { type: 'number', label: 'Ending balance', description: 'Ending (closing) balance on the bank statement, in USD' },
  insuredName: { type: 'text', label: 'Insured name', description: 'Named insured on an insurance quote or policy' },
};

export const PROGRAMS = [
  {
    id: 'bridge', name: 'Bridge', workflowId: 'new_bridge_loan',
    blurb: 'Short-term purchase loan, 12 to 24 months',
    documents: ['Loan application', 'Photo ID', 'Bank statement', 'Purchase contract'],
    facts: ['idName', 'accountHolder', 'bankName', 'statementEndDate', 'endingBalance'],
  },
  {
    id: 'dscr', name: 'Rental (DSCR)', workflowId: 'new_dscr_loan',
    blurb: '30-year rental loan, qualified on rental income',
    documents: ['Loan application', 'Photo ID', 'Lease', 'Property tax bill', 'Insurance quote'],
    facts: ['idName', 'insuredName'],
  },
  { id: 'fix_and_flip', name: 'Fix and flip', workflowId: 'new_fix_and_flip_loan', blurb: 'Purchase plus rehab budget', documents: [], facts: ['idName'] },
  { id: 'ground_up', name: 'Ground-up construction', workflowId: 'new_ground_up_loan', blurb: 'Build on vacant land', documents: [], facts: ['idName'] },
];

export const programById = (id) => PROGRAMS.find((p) => p.id === id);
export const programByWorkflow = (wid) => PROGRAMS.find((p) => p.workflowId === wid);
