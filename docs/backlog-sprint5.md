# Sprint 5 backlog — Security Office interview

Source: Security Office interview, 3 December 2026.

These are next-sprint increments. They are **not** part of the Sprint 4 release
and must not block the deployment of `4f6995d`.

## 1. Shared terminal account with per-transaction officer attribution

**Extends:** #190, but **rewrite #190 before implementation**.

The Security Office does **not** want individual marshal logins or a per-person
Google account for every officer. The front desk keeps one shared terminal
account. What is missing is accountability at the transaction level:

- Keep the shared office credential and the existing `/staff/login` flow.
- Record the **receiving officer** on intake and the **releasing officer** on
  release, payout or transfer, using a staff name or staff ID captured per
  transaction.
- Show the acting officer in the custody record, release receipt and audit
  history.
- Keep the shared account as the authentication boundary; do not introduce
  individual marshal accounts.
- Update #190's title and acceptance criteria accordingly. The current issue
  text still assumes individual UB Google accounts and must be rescoped.

## 2. Retention matrix: 3/30/90 days and semester end

**Extends:** #208 and PR #220; also the login-history retention work (#144,
#155, #180).

The interview introduces more than one retention window. Current login history
has a 30-day floor and 30/90/180/365-day options; that is not the new policy.

- Define which records use 3, 30 or 90 days, and which run to semester end.
- Cover items, found reports, lost reports, login history and audit records.
- Add a semester-end anchor based on the campus calendar (Asia/Manila).
- Add scheduled pruning, legal-hold handling, a prune audit row and admin copy.
- Do not merge PR #220's fixed 30-day cap as the final policy; reuse its
  pagination work where possible.

## 3. Cash-to-finder rule and owner-claim evidence

**Extends:** #196 and the US-34 payout path (#103, #157).

- Encode the six-month reward boundary and Civil Code Art. 719/720 rules.
- Require owner-claim evidence: amount, denomination or description, claimant
  identity and ID reference.
- Keep the one-tenth finder reward on a past-due owner claim and the full payout
  to the finder after the boundary.
- Block early payout, double payout, payout on a non-cash item and release
  without evidence.
- Reconcile with #199, which was closed `wontfix` for the PHP 500 threshold.

## 4. Bill denomination logs

**Extends:** #196 and the cash custody record.

- Record bill counts and denominations at intake, release and finder payout.
- Reconcile the counted total against `cash_amount` and the receipt.
- Keep denominations and amounts out of public projections.
- Add SQL, unit and E2E coverage for mismatches and partial counts.

## 5. Bag `Inclusion:` lists

**New issue; extends:** #198/#213 and conflicts with #202's proposed
100-character notes cap.

- Capture the contents list for bags with an `Inclusion:` label.
- Keep the list staff-only; never expose it in public search, item details or
  announcements.
- Decide whether this is a structured field or an expanded notes field before
  implementing #202.
- Add retention and disposal copy for unclaimed bags.

## 6. NTE audit rules

**New issue; no existing implementation.**

- Add Notice to Explain (NTE) issuance and acknowledgement tracking for the
  Security Office.
- Link an NTE to the relevant release, payout, incident or custody record.
- Restrict NTE access to the appropriate staff role and keep an audit trail.
- Add an admin report or export for open and closed NTEs.

## 7. Terms and policy updates

**Extends:** #197 (terms acceptance) and #196 (cash policy text).

- Update the T&C and staff-facing policy copy for the shared terminal account,
  retention matrix, cash rules, bag inclusions and NTE handling.
- Keep the accepted terms version recorded with staff intake.
- Publish the policy only after the related increments land.

## 8. Category taxonomy

**Extends:** #213; depends on the shared module from #198/#224.

- #213 remains blocked until the Security Office confirms the real category
  list.
- Use the shared `web/src/lib/categories.js` module from #224.
- Keep legacy labels renderable and add old canonical spellings as aliases
  before renaming any category.
