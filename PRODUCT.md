# Biruk-Subli — Product Scope

Biruk-Subli is a centralized lost-and-found registry. It gives one shared index
across the participating offices of a single institution, so a person who loses
something can search once instead of calling each counter in turn. Items are
physically held and released at office counters; the software only records what
is held, where, and who is allowed to hand it back.

The current scope is a **University of Baguio school-wide deployment**.

## Deployment context

The project was originally framed around a city-wide rollout for Baguio City.
That framing no longer applies:

- **20 November 2026** — the Baguio City Management Information and Technology
  Division (MITD) declined city adoption. The City already operates a
  lost-and-found application, so a second city-wide registry was not pursued.
- **23 November 2026** — the product was pitched to the University of Baguio
  Security Office.
- **26 November 2026** — the product was presented to the University of Baguio
  Security Office and Risk Management Office.

The product was consequently re-scoped to a University of Baguio school-wide
deployment covering campus offices that hold lost property.

### Status of the deployment

This repository records the product and its implementation. It does **not**
contain a signed adoption agreement, memorandum of agreement, or formal
acceptance from the University of Baguio. The pitches above are documented
here as context only; treat deployment as proposed and under review, not as
contracted or committed by the University.

## Who uses it

- **Finders and losers (no account).** Anyone can search the shared index by
  text or photo, browse recent items, or file a lost or found report. Filing a
  report returns a reference code and a private close link.
- **Office counters (shared login).** Each participating office signs in with
  one shared counter account, not per-person accounts. Counter staff log items
  into custody, see the items their office holds, and record a release against
  a claimant name and ID reference.
- **Central administrators.** Provision offices and their shared logins, reset
  counter credentials, maintain the search glossary, and review login history
  and usage reports.

## What the product does

- **One shared index.** Items exist only once a counter has accepted physical
  custody, so there are no ghost items in the system.
- **Search by text or photo.** Text search uses BGE-small-en (about 130 MB,
  lazy-loaded). Photo search uses CLIP ViT-B/32. Both produce vectors and
  Postgres/pgvector computes cosine similarity. A Filipino glossary
  (`payong` → `umbrella`, `pitaka` → `wallet`) plus admin-editable synonyms
  bridge local terms to the index.
- **Match suggestions, not automatic claims.** For lost-report matching there
  is a hard similarity floor of `0.55` that an officer may raise but not lower.
  Public search shows confidence tiers (weak, moderate, strong). The officer
  still verifies the item and the claimant's ID before release.
- **Graceful degradation.** If the AI service is unavailable the system does
  not invent a match. Search and submission retry, no half-saved rows are
  written, and photo-embedding failures fall back to text-only matching.
- **Privacy by design.** There are no citizen accounts, so no citizen
  passwords or profiles are stored. There is no public `SELECT` on items, lost
  reports, or found reports; public reads go through `SECURITY DEFINER` RPCs
  with a pinned `search_path`. Verification marks and storage locations are
  staff-only and never appear in search results, so they cannot be used by
  someone posing as an owner.
- **Counter accountability.** Releases require a claimant name and an ID
  reference recorded through the audit RPC. Close links are single-issue
  64-hex-character (256-bit) tokens and closing a report is idempotent.
- **Terms accepted at intake.** A public `/terms` page explains what is
  collected, who can see it, the 30-day and 90-day holding periods, and the
  cash rules. Staff must acknowledge it before recording an item, and the
  record keeps the accepted `terms_version` and `terms_acknowledged_at`.

## What the product does not do

- No peer-to-peer exchange, in-app messaging, or online claims.
- No citizen accounts or public profiles.
- No automated ownership decisions; a human officer makes every release call.
- No city-wide or multi-institution deployment.
- No signed University adoption agreement is represented by this repository.

## Item categories

The counter files each item under one canonical category: General, Electronics,
Bags & Wallets, Documents / IDs, Keys, Personal Accessories, Clothing,
Perishable / Food, Cash, Other. `web/src/lib/categories.js` owns the list; the
public surfaces normalise legacy spellings while still rendering unknown ones.
`items.category` stays free text rather than a CHECK constraint so older rows
remain valid.

Perishable / Food is stored in a designated food shelf or fridge and held only
until the counter closes the same day. The photo is still required. Unclaimed
food is escalated to the officer-in-charge and disposed of under food-safety
rules, and its announcement says it is held only for the day.

## Stack

- **Frontend:** React 19 + Vite, static files, responsive down to 360 px.
- **Data:** Supabase Postgres with pgvector, plus Auth and Edge Functions.
- **Matcher:** a single CPU-only FastAPI service; no GPU requirement.
- **Hosting cost:** a managed database plus a small CPU instance, not GPU rent.

## Pre-launch scope

Before a pilot, the following remain on the roadmap:

- A Data Protection Officer-approved consent notice.
- CAPTCHA and rate limiting on public reports.
- Cross-office RLS hardening.
