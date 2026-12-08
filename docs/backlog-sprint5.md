# Sprint 5 backlog — Security Office interview

Source: Security Office interview, 3 December 2026. Issues filed 7 December 2026;
team decisions finalised 8 December 2026.

These are next-sprint increments. They are **not** part of the Sprint 4 release
and must not block the deployment of `4f6995d`.

## 1. Shared terminal account with per-transaction officer attribution

**Story:** [#233 US-43: Record my name when I receive or release an item](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/233)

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

#190 (US-38: Sign in to the staff dashboard with a UB Google account) stays in
the backlog as-is. It is not a prerequisite for #233 and is not being rewritten.

## 2. Retention matrix (Decided 2026-12-08)

**Story:** [#245 US-48: See when an item's holding period ends and record its disposal](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/245)

Items follow **Office Circular D_SEC No. 05, s. 2025**:

- **General** items are held **30 days**, **valuables** **90 days**. Unclaimed
  items are then donated, recycled or disposed of.
- **Sensitive** items (IDs, passports, keys, bank cards) go back to the issuing
  authority.
- **Perishables** are disposed of immediately.
- **Cash** is not covered by these holds; it follows the finder-reward timeline
  in §3.

Login history stays at **30 days**.

Remaining work: #245 adds automatic flagging of item holding deadlines from
`date_received` (Asia/Manila), the donate/recycle/dispose action with staff
attribution (#233), and the corresponding audit and reporting rows. Reuse the
pagination work from PR #220 where it helps.

## 3. Cash (Decided 2026-12-08)

**Extends:** [#236 US-46: See high-value cash flagged automatically](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/236),
[#196](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/196) and the US-34 payout
path (#103, #157).

Decided rules:

- **No minimum amount.** Any cash turn-in is accepted.
- The **amount is required at intake**; intake cannot be submitted without it.
- **₱1,000 or more is auto-flagged high value** (#236, US-46) and gets the
  valuable treatment: secure storage, end-of-shift handover and extra proof of
  ownership on claim.
- **Unclaimed cash goes to the finder six months after the date received**
  (Civil Code Art. 719, tracked in #196), not at semester end. A past-due owner
  claim keeps the one-tenth finder reward (Art. 720).

#199 (US-40) was closed as **not planned**; the ₱500 threshold it proposed is
not part of the policy.

Bill denomination logs (§4) are part of the cash custody record, not this
decision.

## 4. Bill denomination logs

**Not yet agreed / unfiled.** The interview raised it, but no decision has been
recorded and no issue exists, so it is not committed scope for Sprint 5.

If it is taken up: record bill counts and denominations at intake, release and
finder payout; reconcile the counted total against `cash_amount` and the
receipt; keep denominations and amounts out of public projections; cover
mismatches and partial counts with SQL, unit and E2E tests.

## 5. Bag `Inclusion:` lists

**Not yet agreed / unfiled.** The interview raised it, but no decision has been
recorded and no issue exists, so it is not committed scope for Sprint 5. It
conflicts with #202's proposed 100-character notes cap, which needs rework
regardless.

If it is taken up: capture the contents list for bags with an `Inclusion:`
label, keep it staff-only so it never appears in public search, item details or
announcements, and decide whether it is a structured field or an expanded notes
field before implementing #202.

## 6. NTE workflow

**Not yet agreed / unfiled.** Notice to Explain (NTE) tracking was raised, but
no decision has been recorded and no issue exists, so it is not committed scope
for Sprint 5.

If it is taken up: add NTE issuance and acknowledgement tracking, link an NTE to
the relevant release, payout, incident or custody record, restrict access to the
appropriate staff role, and add an admin report or export for open and closed
NTEs.

## 7. Docs / T&C update

**Extends:** [#197 US-39](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/197)
and its PR #223, plus the cash policy text in #196.

#197 is now incorporating the decided copy:

- the **30/90-day** item retention and disposal rule from Office Circular
  D_SEC No. 05, s. 2025 (§2);
- the **six-month** cash timeline with the Art. 719–720 wording (§3).

Keep the accepted terms version recorded with staff intake, and publish the
policy only after the related increments land. Staff-facing copy for the shared
terminal account, bag inclusions and NTE handling follows once those items are
agreed.

## 8. Category taxonomy

**Extends:** [#213 feat(intake): replace the vague item categories with a usable taxonomy](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/213);
depends on the shared module from #198/#224.

The Security Office does not use formal categories — items go into one logbook
in arrival order. #213 therefore defines the taxonomy for us, and the office
reviews the draft.

Each category carries one of five handling classes: **`cash`**, **`valuable`**,
**`sensitive`**, **`perishable`** and **`general`**. #245 (US-48) reads that
handling class to calculate the retention deadline, so the class — not the
category label — is what drives the policy. Alias handling for legacy category
spellings is documented in #213's issue comments for the assignee.

Also in scope: keep legacy labels renderable, consume the single
`web/src/lib/categories.js` module from #224, and update the intake dropdown,
filters, announcement drafts and public masking to the same list.

## 9. Other filed Sprint 5 issues

Issues filed alongside this backlog on 2026-12-07 that are not covered above.

### Bugs

- [#230 fix(announcement): a dismissed photo caption still appears in the announcement draft](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/230)
- [#231 fix(forms): check that contact fields hold a real email or phone number](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/231)
- [#232 fix(search): received-date range does not narrow public search results](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/232)

### Stories and features

- [#234 US-44: Review open lost reports and close invalid ones](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/234)
- [#235 US-45: Add up to three photos of an item](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/235)
- [#237 feat(search): show cash as one "ask at the counter" result](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/237)
- [#238 feat(home): show staff shortcuts instead of the public report cards when signed in](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/238)
- [#239 feat(staff): filter dashboard search by received date](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/239)
- [#240 US-47: Record when an ID or document is turned over to the city or OSA](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/240)
- [#241 chore(search): add missing Filipino and English search synonyms](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/241)
- [#242 feat(intake): show thumbnails and open matched lost reports from the intake receipt](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/242)
- [#243 feat(login-history): flag sign-ins from outside UB or a new device](https://github.com/DavidDgxd/BIRUK-SUBLI/issues/243) — **on hold**
