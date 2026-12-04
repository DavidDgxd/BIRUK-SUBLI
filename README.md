# Biruk-Subli

Biruk-Subli is a centralized lost-and-found registry for the University of
Baguio. It gives one shared index across participating office counters, so a
person who loses something can search once instead of calling each office in
turn. Items are physically held and released at a counter; the software records
what is held, where, and who is allowed to hand it back.

**Sprint 4 core release:** `4f6995d` — staff intake, public matching and
querying, and claim/release at the counter.

- Product scope and deployment context: [`PRODUCT.md`](PRODUCT.md)
- Frontend notes, routes, environment and deployment: [`web/README.md`](web/README.md)
- Sprint 4 release evidence and parked work: [`docs/sprint4-release.md`](docs/sprint4-release.md)
- Next-sprint backlog: [`docs/backlog-sprint5.md`](docs/backlog-sprint5.md)

## Core workflow

1. **Staff intake** — an office signs in with its shared counter account, records
   a found item, uploads a photo, and files custody through
   `submit_staff_custody`.
2. **Matching and querying** — visitors search by text or photo through
   `match_items_two_tower`; staff see possible lost-report matches on the custody
   receipt through `match_lost_reports`.
3. **Claim and release** — the holding office checks the claimant's ID and records
   the handover through `release_item_at_counter`. Released and paid-out items
   leave the public read paths.

Staff pages are gated by the shared office session. The central admin manages
offices, credentials, login history, synonyms and the usage report.

## Stack

- **Frontend:** React 19, Vite 6, plain CSS, React Router.
- **Data:** Supabase Postgres with pgvector, Supabase Auth, Edge Functions and a
  public photo bucket.
- **Matcher:** a CPU-only FastAPI service using CLIP ViT-B/32 for images,
  BGE-small for text, and BLIP for photo captions.
- **Tests:** Vitest, Playwright, Python `unittest` SQL contract checks, and
  real-Postgres SQL suites.

## Quick start

Requires Node 20+, Python 3.11+, the Supabase CLI, and Docker for a local
Supabase stack.

### Web

```bash
cd web
npm ci
npm run dev       # http://localhost:5173
```

Create `web/.env` (untracked):

```bash
VITE_SUPABASE_URL=...
VITE_SUPABASE_ANON_KEY=...
VITE_AI_SERVICE_URL=http://localhost:8000
```

Do **not** set `VITE_STAFF_DEV_SESSION=true` outside local counter-page work.
It bypasses the real login and is labelled "not real auth" in the UI.

### AI service

```bash
cd ai-service
python3 -m venv venv
venv/bin/pip install -r requirements.txt
venv/bin/uvicorn main:app --host 0.0.0.0 --port 8000
```

The CLIP model loads at startup; the text and caption models load on first use.
Check `GET /health`.

### Supabase

```bash
supabase start
supabase db reset
```

The office provisioning and credential reset functions live in
`supabase/functions/` and need `SUPABASE_URL` plus
`SUPABASE_SERVICE_ROLE_KEY` secrets when deployed.

### Run both servers together

```bash
./dev.sh            # macOS / Linux / WSL
.\start-dev.ps1     # Windows PowerShell
```

Both bind to `0.0.0.0` for LAN testing. See [`web/README.md`](web/README.md)
for the full route and environment reference.

## Verification

Run these before a release. The CI `web` job runs lint and build only, so the
unit and E2E suites below are a local release gate.

```bash
cd web
npm ci
npm run lint
npm test
npm run build

npx playwright install chromium
npx playwright test
```

Targeted core workflow E2E:

```bash
cd web
npx playwright test \
  e2e/staff-login-errors.e2e.js \
  e2e/staff-intake-cash.e2e.js \
  e2e/staff-intake-prefill.e2e.js \
  e2e/staff-intake-lost-report-flags.e2e.js \
  e2e/search-states.e2e.js \
  e2e/search-filters.e2e.js \
  e2e/release-cash-reward.e2e.js \
  e2e/item-custody-record.e2e.js \
  e2e/close-lost-report.e2e.js
```

SQL contract checks (no database needed):

```bash
python3 -m unittest discover -s supabase/tests -p 'test_*.py' -v
```

Real-Postgres suites use the same `pgvector/pgvector:pg16` image as CI. The
commands are in [`docs/sprint4-release.md`](docs/sprint4-release.md).

AI service syntax check:

```bash
python3 -m compileall -q -x '(^|/)venv/' ai-service
```

## Deployment

The repository has no Vercel, Netlify, Render or Docker deployment config, and
CI does not deploy. The release is manual:

1. Build `web/dist` from `main` with the production Supabase and AI URLs.
2. Upload `dist/` to the static host and configure an SPA fallback
   (`/* /index.html 200` or the host equivalent).
3. Apply Supabase migrations with `supabase db push`, deploy the two Edge
   Functions, and set their secrets.
4. Deploy the FastAPI service with the `uvicorn` command above and a public
   HTTPS URL.

Full commands, environment checks and rollback steps are in
[`docs/sprint4-release.md`](docs/sprint4-release.md) and
[`web/README.md`](web/README.md).

## Repository layout

```text
web/                 React app, tests, E2E, styles
ai-service/          FastAPI matcher, captioning and schema mirror
supabase/            migrations, tests and Edge Functions
PRODUCT.md           product scope and deployment context
docs/                Sprint 4 release evidence and next-sprint backlog
```

## Status

The Sprint 4 release covers the core staff intake, public search/matching and
counter release paths. The Security Office interview findings from 3 December
2026 are recorded as next-sprint backlog, not current behaviour. This repository
does not represent a signed University adoption agreement.
