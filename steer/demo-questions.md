# Steer demo questions (task 2.5)

Shared with Person 1 (use as `prove-ai.mjs` test cases) and Person 4 (demo script). This file is NOT in `knowledge/`, so Steer never reads it as a source.

Role = the `role` sent to `/api/chat` (`owner` sees everything; `employee` can't see owner-only docs). Expected answers are what the documents say; the model's wording will differ, but the facts and a verified source quote should match.

| # | Type | Role | Question | Expected answer | Source doc |
| --- | --- | --- | --- | --- | --- |
| 1 | Policy + history | employee | What's the max loan on a fix and flip, and why did it change? | The lower of 90% of total cost (purchase + rehab) and 70% of ARV. The ARV cap was lowered from 75% to 70% in policy v4.2 after the Q2 2026 review found 4 of 31 flips sold below appraised ARV. | Credit Policy; KT fix and flip handover |
| 2 | Process | employee | Why can't I book a draw inspection for Saturday? | Inspections run on weekdays only, in three slots (Morning 9am-12pm, Afternoon 12pm-3pm, Late afternoon 3pm-6pm). | Rehab Draw Process Guide |
| 3 | Policy (new doc) | employee | What's the minimum DSCR on a cash-out refinance, and how are vacant units counted? | At least 1.20 for cash-out refinances (1.00 otherwise). Vacant units count at 90% of market rent. | Rental (DSCR) Program Guide |
| 4 | Policy (new doc) | employee | What does a builder need to qualify for a ground-up construction loan? | At least 2 years in business and 3 homes built in the last 5 years; builder insurance must expire after the closing date. | Ground-up Construction Program Guide |
| 5 | KT (new doc) | employee | Who clears the title condition and how long does it usually take? | Marcus Reed (Closer) owns Title; usually about 3 business days. | KT session transcript: Conditions process |
| 6 | KT (new doc) | employee | What happens to a loan that's Clear to close if someone adds a new condition? | It drops back to Under review until the new condition is cleared. | KT session transcript: Conditions process |
| 7 | People (new doc) | employee | Who is Emily Chen and what does she handle? | The Processor: works with borrowers on documents, owns borrower-facing conditions (bank statements, entity documents, insurance) and uploads documents to the conditions. | Who's Who at Acme Lending |
| 8 | Role filter | owner | How did Q3 2026 compare with Q2 for fix and flip losses? | In Q3, 2 of 36 flips sold below appraised ARV, versus 4 of 31 in Q2. | Q3 2026 Portfolio Review (confidential) |
| 9 | Role filter | employee | How did Q3 2026 compare with Q2 for fix and flip losses? | "I don't know": the Q3 review is owner-only, so an employee must not see it or any quote from it. | (none) |
| 10 | "I don't know" | employee | What's our parental leave policy? | "I don't know". Must not suggest a person, because no document links anyone to this topic. | (none) |

## Notes for the demo script (4.8)

- Best 5-minute picks: #1 (policy with a "why"), #5 (KT question), #10 ("I don't know"). Use #8 then #9 if you want to show role-based access.
- Questions 3 to 7 are what the new knowledge docs add (task 2.1: 5 new demo questions, each with a correct sourced answer).
- Fix and flip numbers (#1) and Q2 numbers (#8, #9) must stay consistent with `credit-policy.md` and the KT transcript.
