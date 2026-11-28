# Loan lifecycle, statuses and turn times

Owner: Operations (Sofia Alvarez). Fictional document for the Steer demo.

## Statuses

Every loan in the portal has one of these statuses:

1. **Submitted**: the application is complete and waiting for an underwriter.
2. **Under review**: an underwriter is reviewing the file and setting conditions.
3. **Approved**: credit has approved the loan, subject to its open conditions.
4. **Clear to close**: every condition is satisfied. The portal sets this automatically when the last open condition is satisfied.
5. **Funded**: the loan has closed and the money has been wired.

If a new condition is added to a loan that is Clear to close, the loan moves back to Under review until that condition is satisfied.

## Turn-time targets (business days)

| Stage | Target |
| --- | --- |
| Submitted to Under review | 1 day |
| Under review to Approved | 3 days for Bridge and Rental (DSCR), 5 days for Fix and flip and Ground-up construction |
| Clear to close to Funded | 2 days |
| Draw inspection report to draw decision | 2 days |

Ground-up construction takes longer because plans, the builder's history and the construction budget are all reviewed.

## Why a loan gets stuck

The most common reasons, from the Q3 2026 operations review:

- Stale or missing comparable sales on fix and flip loans (the top reason, about a third of delays).
- Insurance that doesn't name Acme Lending as mortgagee.
- Entity documents missing for an LLC or corporation borrower.
- Bank statements older than 60 days.

If a loan misses its turn-time target by more than 2 business days, escalate to Sofia Alvarez.
