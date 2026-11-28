# Acme Lending (demo app for Steer)

A small, fictional lending portal with three workflows. It is the "business app we didn't build" that Steer records workflows on and replays during the hackathon demo.

- Zero dependencies: plain Node.js server plus HTML, CSS and JavaScript. No `npm install`, no build step.
- Data lives in `data.json` next to `server.js`. Use **Settings → Reset demo data**, or delete the file, to start over. If the file is from an older version of the app, it's replaced with fresh sample data on start.
- All names, companies and addresses are fictional.

## Run it

Requires Node.js 18 or newer.

```powershell
node server.js
```

Open http://localhost:4300. If the port is busy, the server says so; use another port with:

```powershell
$env:PORT=5000; node server.js
```

## The three workflows at a glance

| # | Workflow | Starts at | Pages | What makes it complex |
| --- | --- | --- | --- | --- |
| 1 | Submit a new loan | `/loans/new/program` | 8 to 14, depending on loan type and answers | Each loan type has its own pages; pages and fields appear based on answers; repeating rows; live calculations; cross-page rules |
| 2 | Add and clear a condition | `/loans` → a loan → **Conditions** tab | 3 plus a dialog | Find an existing loan first; modal form; upload then satisfy; loan status changes |
| 3 | Request a rehab draw | `/loans/AL-1001/draws` | 3-step request | Repeating line items with per-category limits; weekday-only inspection; irreversible submit |

## Sample data

| Loan | Borrower | Program | Status | Useful for |
| --- | --- | --- | --- | --- |
| AL-1001 | Maria Lopez (Lopez Holdings LLC) | Fix and flip, purchase | Funded | Workflow 3: draws (D-1 already paid: Kitchen $13,000, Flooring $4,000) |
| AL-1002 | James Carter (individual) | Rental (DSCR), 3 units | Approved | Workflow 2: one open Insurance condition; satisfying it makes the loan Clear to close |
| AL-1003 | Priya Shah (Northgate Homes Inc) | Bridge, refinance | Submitted | Workflow 2: two open conditions |
| AL-1004 | Daniel Okafor (Summit Ridge Homes LLC) | Ground-up construction | Under review | A full 13-section application to browse |

Users for assigning conditions: Raj Patel (Underwriter), Emily Chen (Processor), Marcus Reed (Closer).

---

## Workflow 1: Submit a new loan

The whole application (pages, fields, which pages appear, and every rule) is defined once in `public/loan-schema.js`. The wizard, the review page, the loan overview and the server's submit check all use that file, so they always agree.

### Pages by loan type

Each page is its own URL: `/loans/new/<page>?draft=<id>`. The stepper at the top shows the path for the answers given so far.

| Page (URL key) | Bridge | Fix and flip | Rental (DSCR) | Ground-up construction |
| --- | --- | --- | --- | --- |
| Loan program (`program`) | ✓ | ✓ | ✓ | ✓ |
| Borrower (`borrower`) | ✓ | ✓ | ✓ | ✓ |
| Guarantors (`guarantors`) | if entity | if entity | if entity | if entity |
| Track record (`experience`) | | ✓ | | ✓ |
| Property (`property`) | ✓ | ✓ | ✓ | ✓ |
| Current financing (`currentFinancing`) | if refinance | if refinance | if refinance | if refinance |
| Loan terms (`terms`) | ✓ | ✓ | ✓ | ✓ |
| Exit strategy (`exit`) | ✓ | | | |
| Rehab budget (`rehab`) | | ✓ | | |
| Scope and contractor (`scope`) | | ✓ | | |
| After-repair value (`arv`) | | ✓ | | |
| Rent roll (`rentRoll`) | | | ✓ | |
| Expenses and DSCR (`expenses`) | | | ✓ | |
| Management (`management`) | | | ✓ | |
| Construction budget (`budget`) | | | | ✓ |
| Builder (`builder`) | | | | ✓ |
| Plans and permits (`permits`) | | | | ✓ |
| Draw schedule (`schedule`) | | | | ✓ |
| Documents (`documents`) | ✓ | ✓ | ✓ | ✓ |
| Declarations (`declarations`) | ✓ | ✓ | ✓ | ✓ |
| Review and submit (`review`) | ✓ | ✓ | ✓ | ✓ |
| **Pages (individual, purchase)** | **8** | **11** | **10** | **12** |
| **Pages (entity, refinance)** | **10** | **13** | **12** | **14** (no cash-out) |

Entity = LLC, Corporation or Trust. Refinance = Refinance or Cash-out refinance.

### What's on each page

| Page | Fields | Shown only when |
| --- | --- | --- |
| Loan program | Loan program; Loan purpose (Purchase, Refinance, Cash-out refinance); live summary of the program's limits | |
| Borrower | Name; Entity type; Entity name; Email; Phone; Credit score; Citizenship | Entity name: entity borrowers |
| Guarantors | 1 to 3 rows: name, ownership %, credit score, email; live ownership total | |
| Track record | Projects completed in 3 years; 0 to 5 project rows: address, type, sale price, completion date | |
| Property | Address, City, State, ZIP, Property type (incl. Vacant land), Units, Purchase price or land cost, As-is value, Square feet, Year built | Units: 2-4 unit. Square feet and year built: not vacant land |
| Current financing | Current lender, Payoff amount, Maturity date, Monthly payment; Cash-out amount and use | Cash-out fields: cash-out refinance |
| Loan terms | Loan amount, Term (12/18/24/360), Rate type, Interest-only, Target closing date, Notes | |
| Exit strategy | Exit strategy, Exit date, Value at exit, Refinance lender, How you'll get there | Refinance lender: refinance exits |
| Rehab budget | 1 to 8 line items: category, amount, description; live total cost and loan limit | |
| Scope and contractor | Contractor, Licensed, Permits required, Permit status, Start date, Duration, Structural work, Structural engineer | Permit status: permits required. Engineer: structural work |
| After-repair value | ARV; 2 to 3 comparable sales: address, price, date, square feet; live 70% limit | |
| Rent roll | One row per unit (1, or 2 to 4): lease status, monthly rent, lease end, bedrooms | Lease end: leased units |
| Expenses and DSCR | Annual taxes, Annual insurance, Monthly HOA; live DSCR | |
| Management | Management type, Company, Fee %, Short-term rental, Platform, 12-month STR revenue | Company and fee: third-party. Platform and revenue: short-term rental |
| Construction budget | 1 to 8 hard-cost rows: category, amount; Soft costs; Contingency; live project cost and 85% limit | |
| Builder | Company, License number, Years in business, Homes built, Insurance expiry, Borrower is builder | |
| Plans and permits | Plan status, Permit number, Expected approval date, Zoning confirmed, Planned square feet, Utilities | Permit number: approved. Expected approval: under review |
| Draw schedule | 5 fixed milestones (Foundation, Framing, Dry-in, Rough-ins, Final completion): percent, target date; live total | |
| Documents | One status per required document (Attached / Will provide before closing / Not applicable for optional ones) plus a file | File: when "Attached". The document list itself depends on program, purpose, entity and leases |
| Declarations | Bankruptcy, Foreclosure, Lawsuit, Owner-occupied (Yes/No); certification checkbox | Explanation box: each "Yes" |

Each **Next** checks the page and blocks with a list of what to fix (the fields are outlined in red). **Review and submit** lists every section with Edit links, flags anything still wrong, and **Submit loan** runs every check again on the server.

### Rules by loan type

| Program | Credit minimum | Loan limit | Term | Other rules |
| --- | --- | --- | --- | --- |
| Bridge | 620 | 75% of purchase price (or value, for refinances) | 12-24 months | Exit date after closing and before maturity; exit value above the loan amount |
| Fix and flip | 640 | 90% of purchase + rehab, and 70% of after-repair value | 12-24 months | Licensed contractor; permits applied for; start after closing; leave 2 months to sell; ARV above total cost; comps sold in the last 12 months; no duplicate rehab categories |
| Rental (DSCR) | 660 | 80% of price or value (75% for cash-out) | 360 months | DSCR at least 1.00 (1.20 for cash-out), vacant units at 90% of market rent; leases not expired; no short-term rentals in New York; no Florida condos; 4 units need a third-party manager |
| Ground-up construction | 680 | 85% of land + hard + soft + contingency | 12-24 months | Vacant land only; 2+ past projects including a ground-up; contingency at least 5% of hard costs; builder 2+ years and 3+ homes; insurance past closing; plans at least under review and approved before closing; zoning confirmed; milestones total 100%, in date order, finishing before maturity |

Rules for everyone:

- Guarantors (entity borrowers): ownership totals 100%; each meets the program's credit minimum.
- Foreign nationals: Rental (DSCR) only.
- Refinances: payoff below the property value; loan amount covers the payoff (plus cash-out).
- Ground-up can't be a cash-out refinance.
- Closing date in the future; ZIP is 5 digits.
- Declarations: each "Yes" needs an explanation; the borrower can't live in the property; bankruptcy plus foreclosure needs manual review.
- Documents: required ones can't be "Not applicable"; "Attached" needs a file.

DSCR = monthly rent ÷ (principal and interest at an assumed 7.5% over 30 years + taxes/12 + insurance/12 + HOA).

### After submit

The loan is created as **Submitted** with conditions for underwriting:

- Every loan: Appraisal (as-complete for fix-and-flip and ground-up) and Title.
- Bridge: Confirm exit strategy. Fix and flip: Review scope of work and contractor. Rental (DSCR): Landlord insurance. Ground-up: Builder approval, and Plan and permit review.
- Every document marked "Will provide before closing" becomes a "Provide …" condition, which feeds straight into workflow 2.

---

## Workflow 2: Add and clear a condition

1. **Loans** → search for the borrower → open the loan.
2. Open the **Conditions** tab (`/loans/AL-1003/conditions`).
3. **+ Add condition** opens a dialog: Condition type (Appraisal, Title, Insurance, Entity documents, Bank statements, Other), Assigned to, Description, Due date. **Save condition**.
4. On a condition row: **Upload document**, then **Mark satisfied** (disabled until a document is uploaded).
5. When every condition is satisfied, the loan becomes **Clear to close**. Adding a new open condition to a Clear-to-close loan moves it back to **Under review**.

Rules: all dialog fields are required; due date must be in the future; a condition can't be satisfied without a document.

---

## Workflow 3: Request a rehab draw

Only on **funded fix and flip** loans (AL-1001 in the sample data).

1. Loan → **Draws** tab (`/loans/AL-1001/draws`): budget by category, remaining amounts, draw history.
2. **+ New draw request** → `/loans/AL-1001/draws/new/lines`: 1 to 4 line items (category with "$X left" shown, amount). Live total against the undrawn balance.
3. **Photos and inspection** → `/draws/new/inspection`: photos (optional, multiple), inspection date, time slot, site contact name and phone.
4. **Review and submit** → **Submit draw request** (irreversible). The draw is created as **Pending approval**.

AL-1001 remaining before any new draw: Kitchen $12,000, Bathrooms $10,000, Roofing $15,000, Flooring $6,000.

| Rule | Error text |
| --- | --- |
| Each line within that category's remaining budget | "Kitchen: $15,000 requested but only $12,000 remains." |
| No duplicate categories | "Kitchen appears more than once; combine it into one line." |
| Total within the undrawn balance | "Draw total $60,000 exceeds the undrawn rehab balance of $43,000." |
| Inspection date in the future and on a weekday | "Inspections can't be scheduled on weekends." |
| Time slot and site contact required | "Choose an inspection time slot." |

---

## API

All JSON. Steer's recorder sees these calls as the pages run.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/meta` | Users, condition types, inspection slots |
| GET | `/api/loans` | All loans, newest first |
| GET | `/api/loans/:id` | One loan, plus `remaining` rehab budget per category |
| POST | `/api/drafts` | Start a new-loan draft |
| GET / PUT | `/api/drafts/:id` | Read a draft, or save one page: `{ "<page key>": { ...fields } }` (replaces that page's data) |
| POST | `/api/drafts/:id/submit` | Check every visible page and create the loan (201), or return `errors` with `section` and `message` (422) |
| POST | `/api/loans/:id/conditions` | Add a condition |
| POST | `/api/loans/:id/conditions/:cid/document` | Attach a document: `{ "fileName": "..." }` |
| POST | `/api/loans/:id/conditions/:cid/satisfy` | Mark satisfied |
| POST | `/api/loans/:id/draw-drafts` | Start a draw request (funded fix and flip only) |
| GET / PUT | `/api/draw-drafts/:id` | Read or save `{ "lines": [...] }` or `{ "inspection": {...} }` |
| POST | `/api/draw-drafts/:id/submit` | Validate and create the draw |
| GET / PUT | `/api/settings` | Demo controls |
| POST | `/api/reset` | Restore sample data |

## Demo controls (Settings page)

- **Simulate a UI change:** on Loan terms, "Loan amount" becomes "Requested amount" and its `id`, `name` and `data-testid` change, so a recorded workflow can't find it. Steer should stop at that step and report what finished.
- **Slow mode:** every API call waits 1.5 seconds, to show Steer waiting for pages.
- **Reset demo data:** restores the four sample loans.

## Suggested Steer demo prompts

| Workflow | Prompt | What it shows |
| --- | --- | --- |
| 1 (Fix and flip, 11-12 pages) | "Submit a fix and flip purchase for Lopez Holdings LLC, guaranteed 100% by Maria Lopez (742 credit). 12 Oak St Austin TX 78704, single family, buying at $400k, worth $410k. $60k rehab: $30k kitchen, $20k roofing, $10k flooring, Good Builders (licensed), permits approved, starting a week after closing for 6 months. ARV $600k. Asking $400k, 12 months fixed, interest-only, closing Jan 15." | Branching pages, repeating rows, missing-detail questions (email, citizenship, comps, documents, declarations) |
| 1 (failure) | Same, but "asking $420k" | Exceeds 90% of cost ($414,000); Steer or the app catches it |
| 1 (Rental, cash-out) | "Cash-out refinance on 77 Bay Rd Tampa, a 3-unit worth $700k, owe $300k to Old Bank, want $100k out to buy another property..." | Current financing page, rent roll with one row per unit, DSCR 1.20 rule |
| 1 (Ground-up, 13 pages) | "New construction loan for Summit Ridge Homes LLC on Lot 7 Hawthorne Dr Nashville, land $150k..." | The longest path: budget, builder, permits, 5-milestone schedule |
| 2 | "Add a bank statements condition to Priya Shah's loan, due next Friday, assigned to Emily." | Find the loan first, then fill a dialog |
| 2 | "Clear the insurance condition on James Carter's loan with insurance-binder.pdf." | Upload then satisfy; loan becomes Clear to close |
| 3 | "Request a draw on Maria Lopez's loan: $12k kitchen and $6k roofing, inspection next Tuesday morning, contact Maria." | Line items, per-category limits, weekday inspection, stop before Submit |
| 3 (failure) | Same, but "$15k kitchen" | Exceeds remaining $12,000 for Kitchen |
