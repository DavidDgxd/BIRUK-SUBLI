# Biruk-Subli (web)

Frontend for Biruk-Subli, a capstone demo presenting the University of
Baguio's centralized lost-and-found system. Items are held and released at
participating office counters. The site helps visitors find where an item is
held and report lost or found items. It does not support peer-to-peer
exchange, in-app messaging, or online claims. The interface wears the
official UB identity (seal, crimson, Poppins/Raleway).

**Status:** landing page, search results, public item pages, the lost- and found-item
reports, the office directory, the shared office login with counter intake and held
items, and the admin offices and search-synonym screens are built.

## Getting started

Requires Node 20+.

```bash
npm install
npm run dev       # http://localhost:5173
npm run lint
npm run build     # outputs dist/
npm run preview   # serves dist/ on http://localhost:4173
```

## Project structure

```
index.html            self-hosted UB fonts (Poppins, Raleway), theme-color meta
public/assets/ub/     official UB seal, wordmark, favicon crops, fonts
src/
  main.jsx            mounts the app and imports styles.css
  App.jsx             route table
  styles.css          tokens and all UI, one section per area
  context/
    StaffAuthContext.jsx   shared office session and sign-out
  lib/                Supabase client, search, reports, intake, release
  pages/              Landing, SearchResults, ItemDetails, ReportLost, ReportFound,
                      Offices, Terms, StaffIntake, StaffItems, StaffLogin,
                      AdminOffices, AdminSynonyms
  components/         SearchPanel, ResultCard, report forms, dialogs, staff bar
```

## Theme

- All colour, font and shape values live in the token blocks at the top of
  `src/styles.css` (light, dark, and the landing-page scope). Components
  reference `var(--*)` tokens only. The palette is the official University of
  Baguio web identity: crimson `#C3151C`, charcoal ink, institutional gray,
  and the seal's green reserved for found/success.
- Headings use Poppins; body copy uses Raleway.
- Spacing, type scale, elevation and layout tokens are in section 1 of `styles.css`.
- Light and dark follow `prefers-color-scheme`.

## Environment

Create `.env` (untracked) and set:

```
VITE_SUPABASE_URL=...
VITE_SUPABASE_ANON_KEY=...
VITE_AI_SERVICE_URL=http://localhost:8000
```

The Supabase client is created at import time, so the app needs the two
`VITE_SUPABASE_*` values to start at all.

Optional, for working on the counter pages without a credential:

```
VITE_STAFF_DEV_SESSION=true          # acts as UB_SECURITY; labelled "not real auth"
VITE_STAFF_OFFICE_ID=UB_SECURITY     # office to act as
VITE_STAFF_OFFICE_NAME=...
```

The mock session is only ever handed out when `VITE_STAFF_DEV_SESSION` is
explicitly set to `true` — a normal `npm run dev` shows the real login screen.

It covers the counter pages only. `/admin/offices` needs a real central-admin
sign-in in every build, because the provision and reset Edge Functions verify
the caller's role server-side and the mock holds no Supabase session to verify.

Restart `npm run dev` after changing `.env`. The AI service must allow CORS from the
web origin (for example `http://localhost:5173`).

## Search flow (`/search`)

`src/lib/searchItems.js` embeds the query and/or photo through the AI service, then
calls the `match_items_two_tower` RPC. Text and image are scored in their own towers
and fused in the database; the browser does not average them. `src/lib/aiService.js`
holds the service contract:

- `POST /embed/query` with form field `text` returns `{ "vector": number[384], "expanded_text": string, "additions": string[] }`
- `POST /embed/image` with form field `file` returns `{ "vector": number[512] }`
- `POST /caption/image` with form field `file` returns `{ "caption": string }`
- `POST /embed/text` (used by the report forms) returns `{ "vector": number[512] }`

`/embed/query` expands known Filipino terms to English using the built-in glossary
and the editable synonym vocabulary. The glossary is Filipino-only today; other
Philippine languages pass through unchanged. The results page shows the synonyms
that were added and offers "Search my exact words"; the typed query is never
rewritten.

The RPC scores `0.65 * text similarity + 0.35 * image similarity` (or whichever
modality exists) and adds `0.25 * lexical score` for an exact-token or trigram hit.
It applies a 0.30 candidate floor. The results page splits confident hits from
weaker candidates so a loose match is not shown as a firm one. `MATCH_THRESHOLD`,
`BEST_FLOOR`, `POSSIBLE_FLOOR` and `MATCH_COUNT` live in `searchItems.js`.

If the AI service or the two-tower RPC is unavailable, the client falls back to the
legacy CLIP text embedding with `match_items_hybrid`, then `match_items`. The page
has loading, empty, error (with retry) and no-query states.

US-5 / #212: the staff intake form sends a newly selected photo to
`/caption/image`. The returned caption pre-fills the public **Item Name** when it
is empty (or still holds the previous suggestion) and is always shown as a
suggestion next to that field, which the staffer can edit or re-apply. The
private verification notes are never auto-filled. The full caption is stored
separately in `items.ai_caption` — the Item Name is capped at
`MAX_TITLE_LENGTH`, but the untruncated caption is what reaches `ai_caption` and
the announcement draft.

US-15: only items still in custody are eligible. `match_items_two_tower` excludes
`released`, `resolved`, `transferred` and `disposed` rows before ranking, and
`searchItems.js` repeats that status guard on the returned page so a stale RPC
or a status change mid-query cannot surface an item that is already gone.

#237: found cash is never a public result. `match_items_two_tower`,
`match_items_hybrid`, `match_items` and `list_public_items` leave cash rows out
(by `is_cash` or the Cash category), so no result, page or count shows whether
any cash is held. `searchItems.js` and `publicItems.js` drop cash again in case a
stale RPC returns it. A search containing a money word (`isCashQuery()` in
`src/lib/publicMasking.js`: cash, money, pera, salapi, kuarta, barya, coins, pesos and similar)
shows one **Lost money?** card linking to `/offices`, whether or not any cash is
held, so the card reveals nothing. Documents / IDs are still listed, masked.
The detail RPC `get_item_public` is the one path that stays open for cash, with a
gate: an anonymous visitor who opens a held cash item's link directly gets the
existing not-found page, and so does staff of another office. Active staff of
the item's holding office and the central admin still get the masked `Cash` row
(title `Cash`, category `Cash`, no image), and the response signature is
unchanged. The `VITE_STAFF_DEV_SESSION` dev mock has no Supabase auth, so it
reads as a visitor and sees the cash page as not-found too.

US-20 adds a filter bar on the results page. The holding-office and receipt-date
range are applied by the RPC (`filter_office`, `date_from`, `date_to`) before its
match limit, so a narrow filter cannot be defeated by a full page of other
matches. The applied values are kept in `/search` query parameters
(`office`, `from`, `to`) so the filtered results survive a refresh or can be
shared.

## Routes and the search hand-off

| Path | Status |
|---|---|
| `/` | Landing page (built) |
| `/search` | Search results (built) |
| `/items/:id` | Public item details with counter, hours and collection checklist; the holding office also sees the private verification notes (#205) (built) |
| `/report/lost` | Lost-item report form (built) |
| `/report/found` | Found-item report form (built) |
| `/offices` | Public drop-off office directory (built) |
| `/terms` | Terms and handling rules, with the intake acknowledgement version (built) |
| `/staff/login` | Shared office login, and the central admin's sign-in (built) |
| `/staff/intake` | Staff counter intake (built) |
| `/staff/items` | Items currently held by the signed-in office, the citywide open lost-report queue, and one dashboard search for held items and lost-report codes (built) |
| `/admin/offices` | Central admin: participating offices, held counts, logins and credential reset (built) |
| `/admin/login-history` | Central admin: sign-in history, 10 rows per page, 30-day retention (built) |
| `/admin/synonyms` | Central admin: search synonym vocabulary (built) |
| `*` | Not-found placeholder |

`SearchPanel` navigates to `/search` with:

- `?q=<text>`: free text, English or Filipino. Synonym expansion and embedding
  happen server side; the results page shows the synonyms that were added.
- `location.state.photo`: optional `File` (JPG, PNG or WebP, 8 MB max). It is
  lost on a hard reload, so the results page should handle it being absent.

A search needs text or a photo. Otherwise the form shows an inline error.

## Lost-item reports (`/report/lost`)

`LostReportForm` submits through `src/lib/lostReport.js`. It embeds the description
with both towers (CLIP for the legacy combined vector and BGE for the
two-tower reverse match) and the optional photo with CLIP, all concurrently.
The legacy halves are averaged with `combineEmbeddings`; the per-modality
vectors are sent as `p_text_embedding` and `p_image_embedding` (issue #151).
The RPC then stores the report and returns the `ref_code` shown on the confirmation screen.

**Date lost** is required and cannot be in the future. **Time lost (optional)**
sits beside it as an `<input type="time">` (issue 188): it is not required, has
no future-time coupling, stacks under the date on phones and shares a row from
`32rem` up. The client sends `p_time_lost` only when it is filled — a blank
field is omitted, so `lost_reports.time_lost` stays `null`. The counter close
panel shows it when present and omits the row otherwise.

The confirmation shows **only** the reference code and guidance to bring or
quote it at the Security Office counter. There is no private close link, no copy
button and no close key (issue #193). See [Closing a lost report](#closing-a-lost-report).

The RPC exists because `lost_reports` has an INSERT policy for `anon` but **no
SELECT policy** (`contact_info` is staff-visible PII, so an anon SELECT policy
would leak every report). Without SELECT, PostgREST cannot return the inserted
row, so a plain insert can never hand back the `ref_code`. The SECURITY DEFINER
function inserts and returns only that code (`returns table (ref_code text)`).

The photo is used for matching only — it is never uploaded and `image_url` is
inserted as null. If the photo cannot be embedded within 8 seconds, the report is
filed on text alone rather than failing.

## Found-item reports (`/report/found`)

`FoundReportForm` submits through `src/lib/foundReport.js`. Unlike a lost report,
the photo is **required and stored**: `src/lib/storage.js` re-encodes it to WebP
(downscaling until it fits) and uploads it to the public `item-photos` bucket,
which accepts WebP only, up to 2 MB. The bucket already has an `anon` INSERT
policy and a public SELECT policy, so no account is needed and the resulting
public URL is stored on the report.

The note and found location, plus the photo, are embedded concurrently with
`Promise.all`; the 512-dim vectors are averaged with `combineEmbeddings` and
stored in `found_reports.embedding`, so a find can later be reverse-matched
against open lost reports. The row is written through the `submit_found_report`
RPC, which exists for the same reason as `submit_lost_report`: anon can INSERT but
cannot SELECT (`finder_contact` is PII), so a plain insert could not return the
`ref_code`. If the photo cannot be embedded within 8 seconds the report is still
filed and the photo still stored — it simply matches on text alone.

`found_reports.embedding` is nullable, so rows logged by hand without a vector
remain valid.

## Closing a lost report

Closing is **staff-only** (issue #193, superseding US-33). A citizen closes a
report by quoting their reference code at the Security Office counter; the
office looks the report up and closes it from the counter panel on
`/staff/items`:

- `staff_lookup_lost_report(p_ref_code)` projects only the ref code, description,
  area, date, optional time and status — never `contact_info`.
- `staff_close_lost_report(p_ref_code, p_reason, p_note)` closes only an `open`
  report, records `closed_at`, `closed_by = 'staff'`, the reason and the optional
  note, and is idempotent for a report that is already closed. Both require a
  signed-in active office or the `central_admin` claim.

US-44 makes the reason mandatory: `claimed`, `invalid`, `duplicate`, or `other`
with a short note (280 characters). The reason is stored in `close_reason` and
`close_note`, both constrained by the table. A repeat close on a non-open report
returns its existing status and never overwrites the first closure's audit
fields.

There is no public `/close-report` route, no close link and no `close_key`
column. The US-33 public self-close RPC `close_lost_report_by_key` was dropped
by `supabase/migrations/20261204120000_issue193_retire_public_close.sql`, which
also removes the `close_key` column. Only the staff RPCs write `closed_by` now;
the `'self'` value stays valid in the check so pre-#193 rows keep their original
attribution instead of being rewritten. An
old `/close-report?ref=…&key=…` link now falls through to the "Page not found"
placeholder and closes nothing. Once a report is closed it is excluded from
reverse matching by its `closed_at` guard.

### Open lost reports queue (US-44)

The held-items page also lists every still-open report across all counters,
newest first. The queue is citywide on purpose: a report filed near one counter
is just as likely to be closed at another. `staff_list_open_lost_reports()`
projects only what the queue renders (reference code, date lost, area,
description, the optional photo and the date filed) and selects neither
`contact_info` nor any staff-only field; `lost_reports` still has no SELECT
policy for browser roles.

Each row closes through the same `staff_close_lost_report` call with its reason.
The queue has distinct loading, empty, error and retry states, keeps the office's
held-items list below it, and is usable by keyboard and screen reader in both
themes. The reference-code lookup copy on the counter panel now says "Student or
visitor" rather than "Citizen".

## Drop-off offices (`/offices`)

US-9: the public directory lists each participating counter with its address and counter hours. It reads offices through listPublicOffices(), which projects only id, name, address and counter_hours and filters status = 'active' in Postgres — the table has a public SELECT policy, so no login, RPC or Edge Function is needed. listOffices() stays for /admin/offices. The same OfficeDirectory component appears on the found-report receipt, and the site header links to the page.

## Staff intake and pending self-reports (`/staff/intake`)

US-10: the counter shows the citywide queue of `found_reports` whose status is
`pending`. A signed-in staff session reads the rows directly; anonymous visitors
cannot, because `found_reports` has no public SELECT policy (`finder_contact` is
PII). The queue is intentionally not scoped to one office — the finder can hand
the item in at any participating counter.

Selecting a report copies its `image_url` into the photo preview and its
`short_note` into the Item Name and private verification notes. The officer still
records the category and storage location, and edits the private verification
notes as needed. The date received defaults to today and is only changed when the
item was handed in on an earlier day. If the report photo is kept, the existing public
URL is reused instead of uploading a second copy; choosing a new file replaces it
normally.

Submitting calls `submit_staff_custody` with `p_found_report_id`. The RPC inserts
the item and flips the report to `converted_at_intake` in one transaction. A
stale selection (already converted at another counter) raises `P0002` and rolls
the insert back.

### Terms acknowledgement (US-39)

`/terms` states the collection, visibility, retention and cash rules. The intake
form summarises the same rules, links to the full page in a new tab so the
half-filled form is kept, and requires an acknowledgement checkbox. Submitting
without it is blocked with an inline error and focus on the checkbox. Once
checked, the intake sends `TERMS_VERSION` from `src/lib/terms.js` as
`p_terms_version`; the RPC stores it with `terms_acknowledged_at` on the item.
Recording another item clears the checkbox. The page covers the multi-office
scope (the office that received or holds the item), staff names at intake and
release, plural photos, 30-day general and 90-day valuable holding periods under
Office Circular D_SEC No. 05, s. 2025, and cash under Civil Code Art. 719–720
(six months to the finder, one-tenth reward before then, ₱1,000+ flagged as high
value). It does not claim that the system flags deadlines automatically.

US-43: because the office login is shared, intake also records who received the
item. The **Received by** field starts empty on every entry (never pre-filled,
including from a self-report) and submission is blocked until the staff member
on shift types their name; `submit_staff_custody` stores it as
`received_by_name` and rejects a blank or over-80-character name. The same
rule applies at the other counter steps — **Released by** in
`release_item_at_counter` (`released_by_name`) and **Paid out by** in
`release_cash_reward_to_finder` (`finder_payout_by_name`) — and
`get_item_custody_record` returns all three names to the holding office only,
and `get_item_public` returns `received_by_name` on the item page only to
staff of the holding office (or the central admin); other offices and anon
callers get null. The search/browse read paths
never select them, and items recorded before US-43 have null names, shown
as "Not recorded". The migration and the web change ship together: the old
web does not send handler names, so the new RPCs reject its submissions,
and the new web sends parameters the old RPCs do not accept.

### Possible lost-item matches (US-16)

`submit_staff_custody` returns the receipt reference and the new item's id, and
the item receipt uses that id to check the item against open lost-item
reports. The check is advisory: nothing is sent to the person who reported the
loss, the item is not reserved, and a failed check leaves the item logged and
the receipt valid. The officer calls the contact outside the system.

The panel calls `match_lost_reports` with the item id only, so the vectors stay
in the database and only a signed-in session can run the check. Reverse matching
uses the same two-tower split as public search (issue #151): the BGE text tower
(384-dim) flags a report at `TEXT_STRONG_FLOOR` (0.75), and the CLIP image
tower (512-dim) flags one at `IMAGE_STRONG_FLOOR` (0.82) when both the item and
the report carry a photo embedding. A text-only report therefore flags again
instead of being held below the old 0.68 CLIP floor. A caller may raise the bar
on the winning score; it cannot lower the per-modality floors. At most five
reports come back, highest similarity first. Only `open` reports are considered
(a report closed through the staff close path is excluded by its `closed_at`
guard), an item that has left custody matches nothing, a report whose stored
vector is degenerate (zero) is skipped because its similarity is undefined, and
a pairing already dismissed for this item is left out. Dismissal is scoped to
the one item, so the same report stays eligible for a different item.

The panel shows a loading state while the check runs; rows with description,
area, date lost, contact detail and similarity; a no-close-reports message when
nothing matches (with no dismiss controls); and an error with Try again when the
check fails. Try again re-runs the check for the same item and never resubmits
custody. Dismissing a row writes the pair to `dismissed_matches` and removes the
row; a failed dismissal keeps the row and shows an inline error. The dev-mock
session (`VITE_STAFF_DEV_SESSION`) runs on the anon key, which has no execute
grant on the match or dismissal RPC, so the panel shows an explicit unavailable
state and makes no call. Flags and contact detail live in memory for the life of
the receipt only; nothing is written to client storage.

## Item categories (#213)

`src/lib/categories.js` is the single taxonomy, and every category carries
2–3 example items plus exactly one handling class (`cash`, `valuable`,
`sensitive`, `perishable`, `general`). The class is stored with the category
for later stories; nothing enforces retention or disposal from it yet.
Intake, public browse, search and announcement drafts all read the module, so
the list is spelled once:

| Category | Examples | Handling |
|---|---|---|
| Electronics & Gadgets | Phones, tablets, laptops, chargers, earphones, smartwatches | Valuable |
| Wallets & Purses | Wallets, coin purses, card holders | Valuable |
| Cash | Loose cash, envelopes with money | Cash (six-month finder reward; ₱1,000+ is high value) |
| Government IDs & Documents | National/government IDs, passports, licences, bank cards | Sensitive → issuing authority / city |
| Campus IDs & Documents | UB student/staff IDs, UB forms and certificates | Sensitive → OSA |
| Keys & Keychains | Room keys, car keys, keychains with fobs | Sensitive (priority return) |
| Bags & Luggage | Backpacks, handbags, tote bags, suitcases | General |
| Eyewear | Eyeglasses, sunglasses, cases | General |
| Jewelry & Watches | Rings, necklaces, bracelets, non-smart watches | Valuable |
| Clothing & Uniforms | Jackets, PE uniforms, caps, shoes | General |
| Books & School Supplies | Textbooks, notebooks, calculators, art supplies | General |
| Umbrellas & Rain Gear | Umbrellas, raincoats | General |
| Water Bottles & Tumblers | Reusable bottles, flasks, tumblers | General |
| Sports & PE Equipment | Balls, rackets, gym gear | General |
| Food & Perishables | Packed meals, snacks, drinks | Perishable |
| Other | Only when nothing else fits | General |

Selection guidance for the counter:

- Pick the item itself, not its contents: a wallet with money in it is
  Wallets & Purses; a loose envelope of bills is Cash.
- A smartwatch is Electronics & Gadgets; a plain watch is Jewelry & Watches.
- UB IDs and forms go to Campus IDs & Documents; passports, licences and
  national/city IDs go to Government IDs & Documents.
- `Other` is gated: the form shows why, and the private verification notes
  must be long enough to identify the item (10+ characters) before submit.

`Food & Perishables` shows its handling rules before submit: designated food
shelf or fridge, held only until the counter closes today, photo still
required, escalate unclaimed food to the officer-in-charge for disposal under
food-safety rules. Announcement drafts add a same-day holding notice in
English and Filipino. Perishable titles, photos and categories stay visible
publicly.

Masking is unchanged in kind, widened in reach: both ID categories — and every
legacy document spelling — are masked on public surfaces under the single
generic label `Documents / IDs` (title, category, photo and search text never
reveal the subtype). Staff surfaces still show the true category. Cash still
asks for amount and finder details and keeps the reward clock.

Legacy rows: `normalizeCategory()` maps only unambiguous renames
(`Electronics`, `Clothing`, `Keys`, `Perishable / Food`, `food`) onto the new
labels and leaves splits untouched — the old combined `Documents / IDs`,
`Bags & Wallets`, `Personal Accessories` and `General` keep their stored
spelling for display and stay searchable, because mapping them would guess
which new category the item belongs to. `items.category` deliberately keeps
no CHECK constraint and the taxonomy migration rewrites no rows: legacy rows
and staff-typed values would block it. The matching SQL migration must be
applied before the web release that offers the new labels.

## Dashboard search (`/staff/items`)

US-42 adds one search box to the held-items page. Typing filters the
already office-scoped list in the browser by title, category or reference code
(`BS-…`); matching is case-insensitive and ignores surrounding whitespace, so
clearing the box restores the full list without a reload. A complete
lost-report code (`LR-…`) also calls `staffLookupLostReport` after a short
debounce; a newer query aborts the older request. The result shows the same
summary the counter already relies on (code, description, area, date lost and
status) and can prefill the existing close panel, but never `contact_info`.
Each held-item row keeps the office's own storage location and private
verification notes (#205); they are never search keys, so typing a private mark
cannot confirm that an item exists. Loading, empty, no-match, not-found and
error states are separate.
No office selector is involved: the held-items query keeps its
`holding_office_id` and `status = 'held'` filters.

## High-value cash (US-46)

Cash of **PHP 1,000.00 or more** is high value. `items.is_high_value_cash` is a
stored generated column (`category = 'Cash'` and a non-null amount at or above
the threshold), so it follows `cash_amount` whenever the amount is recorded or
corrected. The threshold lives once in the database and once in
`src/lib/categories.js` (`HIGH_VALUE_CASH_THRESHOLD`, `isHighValueCash()`).
The flag and the amount stay staff-only: public search, browse and
`get_item_public` never select either field.

- **Intake** now requires a counted amount for a Cash item. An empty, zero,
  negative or non-numeric amount is rejected inline with
  `Enter the amount counted.` and `submit_staff_custody` rejects a missing or
  non-positive amount (`A cash amount greater than zero is required.`). The form
  shows the **High value** badge and locked-cabinet guidance as soon as the
  typed amount reaches the threshold.
- **Held items** shows the same badge and a **High value cash only** checkbox
  that filters the office-scoped list locally, combined with the text and
  received-date filters.
- **Cash reminders** marks a high-value item with the badge.
- **Release to owner** requires the officer to tick
  `Claimant correctly stated the amount and the bills or coins` before
  `release_item_at_counter` accepts a high-value release. The RPC enforces this
  too; a missing acknowledgment is rejected with the same wording. Finder
  payouts (`release_cash_reward_to_finder`) do not use this gate.
- **Legacy rows** logged before the amount was required keep a null amount.
  They show `Not recorded` and no badge. The holding office can enter the
  amount on the item page through `set_item_cash_amount` (`> 0` only), which
  recomputes the generated flag. Public projections still omit both fields.

## Announcement drafts (US-24)

The item receipt carries a ready-to-post announcement, editable and copyable
in place. `src/lib/announcementDraft.js` builds it from the public item name,
category, office and photo caption only — never the private `description`,
`cash_amount`, storage location or finder/claimant fields. A sanitiser drops
whole sentences containing money, serial and ID numbers, phone numbers, emails
or links, and cash drafts never quote an amount. No new table or RPC is needed.

## Office provisioning (`/admin/offices`)

US-01: the central admin creates a participating office and its shared login.
The page lists `offices` (the table is readable by everyone) and the
"+ ADD AN OFFICE" dialog submits to the `provision-office` Edge Function, which
mints the shared Supabase Auth user with the service_role key and inserts the
`offices` row (`auth_user_id` = the new user). The browser never sees the
service_role key.

Deploy both office-management functions and set the secret they share:

```bash
supabase functions deploy provision-office reset-office-credentials \
  --project-ref vwegcexuyznfsbgzurxa
supabase secrets set SUPABASE_URL=https://vwegcexuyznfsbgzurxa.supabase.co \
  SUPABASE_SERVICE_ROLE_KEY=<service_role_key>
```

Both functions are at `supabase/functions/`, with the shared caller check in
`supabase/functions/_shared/adminAuth.ts`.

## Held items per office (`/admin/offices`)

US-29: the same directory shows each office's current held count. The count comes
from `get_usage_report`, a `SECURITY DEFINER` RPC that checks the
`central_admin` claim, pins `search_path`, and is executable only by
`authenticated` callers. It returns aggregate custody counts, never item rows or
the staff verification notes.

## Usage report (`/admin/usage-report`)

US-30: the central admin's per-office report for a date range, linked from the
office directory. It opens on the current campus month (Asia/Manila) and can be
narrowed to one office. The same `get_usage_report` RPC returns four counts per
office, each credited to the office that did the action, on the Manila day it
happened:

| Column | Counts | Credited to |
|---|---|---|
| Logged | items with `date_received` in the range | `logging_office_id` |
| Released to owner | `released` items by `released_at` | `releasing_office_id` |
| Paid to finder | `paid_to_finder` items by `finder_payout_at` (US-34) | `finder_payout_by` |
| Held now | items currently `held`, ignoring the range | `holding_office_id` |

A finder payout is never counted as a release, and an Art. 720 owner claim is a
release. "Held now" is a live snapshot: transfers keep no history, so a past
holding office can't be known.

The screen, **Export CSV** and **Export PDF** all render one table from
`usageReportTable()` in `src/lib/usageReport.js`, so they always agree. Exports
contain the counts, the range and office filter, and when the report was made.
They never include claimant, finder, ID or cash details. CSV cells go through
the shared `csvCell` formula guard in `src/lib/csv.js`. jsPDF and
`jspdf-autotable` load only when **Export PDF** is clicked, so they stay out of
the main bundle.

## Login history (`/admin/login-history`)

US-37: every office sign-in and failed attempt is appended through
`record_login_attempt` and read only by the central admin through
`admin_list_login_history`. Neither table privilege is granted to a browser
role, so the two `SECURITY DEFINER` RPCs are the whole surface.

Login history is kept for **30 days** and shown **10 rows at a time**. The read
RPC takes `p_limit`/`p_offset`, hides anything older than 30 days and returns
`total_count` with each row, so the page indicator needs no second query. A
trigger on `login_history` deletes expired rows on the next write; the admin's
**Prune expired rows** button runs the same window by hand and records it in
`login_history_prune_audit`. There is no retention picker, and
`admin_prune_login_history` takes no window, so a longer retention cannot be
configured. The office filter stays because the system remains multi-office.

## Credential reset (`/admin/offices`)

US-03: when an office reports its shared login lost or compromised, the admin
issues a new one from the office's row in the directory. The
`reset-office-credentials` Edge Function generates the password server-side — 16
characters in four hyphenated groups, drawn from an alphabet with no `I`, `O`,
`l`, `o`, `0` or `1` so it survives being read down a phone line — writes it to
the office's Auth user, and returns it once. Nothing stores it, so the admin has
to hand it over before closing the dialog; a second reset is the only recovery.

The old password stops working immediately and the office's sessions are ended.
A token already issued stays valid until it expires (an hour by default), so an
office that was actually compromised is locked out within the hour rather than
instantly.

### Making an account the central admin

Both functions refuse anyone without the `central_admin` role claim, and nothing
in the app can grant it — the claim lives in `app_metadata`, which only the
service_role can write. `user_metadata` is *not* a substitute: it is editable by
the user themselves through `supabase.auth.updateUser()`, so a role kept there
could be granted by anyone to themselves.

Create the account in the Dashboard (Authentication → Users), then stamp the
role:

```sql
update auth.users
   set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
                         || '{"role":"central_admin"}'::jsonb
 where email = '<admin email>';
```

The claim is copied into the access token when it is issued, so sign in **after**
stamping — or sign out and back in — or the session will not carry it yet. The
admin signs in at `/staff/login` like everyone else; having no office of their
own, they land on the directory instead of a counter.

## Shared office login (`/staff/login`)

US-02: counter staff sign in with their office's shared credentials and land on
the intake screen — no personal account. `src/lib/staffAuth.js` owns the flow:
`signInWithPassword` against the shared Auth user, then resolve which office
claims it through `offices.auth_user_id` (an ordinary read — the table is
readable by everyone). A login that authenticates but maps to no office, or to a
`suspended` one, is signed straight back out rather than left holding a session.

`src/context/StaffAuthContext.jsx` follows `supabase.auth.onAuthStateChange`, so
a stored login survives a reload and a sign-out in another tab clears this one.
`StaffGate` keeps the counter pages behind the login and holds the page while
the stored session resolves; `StaffBar` shows the office being filed against and
ends the shared session at the end of a shift.

The central admin is the one exception to the office mapping: they carry the
`central_admin` claim instead of an `offices` row, so their session has no
office and `StaffGate`'s `requireAdmin` mode is what admits them to
`/admin/offices`. Default mode now requires an office as well as a session,
which keeps an office-less admin out of the counter pages — intake files items
against an office id and cannot work without one. Both checks are UI only; the
role is re-verified server-side on every admin action.

## Notes

- Fonts are self-hosted woff2 files (Poppins and Raleway, the University of
  Baguio's pairing) in `public/assets/ub/fonts/`, declared with unicode-range
  in `styles.css` so the peso sign renders in face. The official seal image
  sits in the header on every page.
- The UI is plain semantic HTML styled from the tokens in `styles.css`; there is
  no Material 3 dependency or shared theme layer.
- Deploying `dist/` to static hosting: add an SPA fallback so unknown paths serve
  `index.html` (for example a Netlify `_redirects` rule `/* /index.html 200`, or
  the equivalent rewrite on your host), otherwise refreshing `/search` will 404.

## Accessibility and QA checklist (landing page)

- [x] Text contrast at least 4.5:1, non-text at least 3:1, in light and dark
- [x] Tap targets at least 48x48px
- [x] No horizontal scroll at 360, 768 and 1280px
- [x] Light and dark mode
- [x] Icon-only buttons have `aria-label`; the photo preview has `alt`
- [x] Error state (empty search, wrong file type, file too large)
- [x] Keyboard: skip link, Tab order, Enter to submit, focus returns to the field after Clear
- [x] Reduced-motion respected
- [x] Loading and empty states (results page: skeleton, empty, error with retry, no-query)
