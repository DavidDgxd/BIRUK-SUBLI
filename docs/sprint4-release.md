# Sprint 4 release record

**Release date:** 4 December 2026
**Branch:** `main`
**Commit:** `4f6995d1d4b867f1c1c0a230416033ff813e4b34`
**Scope:** core workflow only — Intake, Matching/Querying, Claim/Release.

## Release scope

The Sprint 4 release ships the working core workflow:

- Shared office login and staff gate.
- Found-item intake, photo upload, announcement draft and custody receipt.
- Public text/photo search, browse and item details.
- Advisory lost-report matching on the custody receipt.
- Counter claim verification and release, including cash payout and the closed
  item custody record.
- Lost-report public close link and staff counter lookup.

The 3 December Security Office findings are next-sprint backlog. They are not
part of this release. See `docs/backlog-sprint5.md`.

## Automated verification

Run from the repository root unless noted.

| Check | Command | Result |
| --- | --- | --- |
| Web lint | `cd web && npm run lint` | pass |
| Web unit tests | `cd web && npm test` | 287 passed, 21 files |
| Web production build | `cd web && npm run build` | pass, 403 modules |
| Core E2E | `cd web && npx playwright test ...` | 212 passed across w320, w360, w768, w1280 |
| SQL contract tests | `python3 -m unittest discover -s supabase/tests -p 'test_*.py' -v` | 130 passed |
| AI source compile | `python3 -m compileall -q -x '(^|/)venv/' ai-service` | pass |

The targeted E2E set was:

```text
e2e/staff-login-errors.e2e.js
e2e/staff-intake-cash.e2e.js
e2e/staff-intake-prefill.e2e.js
e2e/staff-intake-lost-report-flags.e2e.js
e2e/search-states.e2e.js
e2e/search-filters.e2e.js
e2e/release-cash-reward.e2e.js
e2e/item-custody-record.e2e.js
e2e/close-lost-report.e2e.js
```

The CI `web` job runs lint and build only. The unit and E2E results above were
run locally for this release; they are the release gate, not a CI duplicate.

The local `ai-service/venv` is excluded from `compileall` because it contains
third-party packages. The application sources compile cleanly.

### Real-Postgres suites

Run these when a local Postgres/pgvector instance is available. They use the
same image as CI:

```bash
docker run --rm -d --name biruk-pg \
  -e POSTGRES_PASSWORD=postgres -p 5433:5432 pgvector/pgvector:pg16

export PGPASSWORD=postgres

psql -h localhost -p 5433 -U postgres -v ON_ERROR_STOP=1 \
  -f supabase/tests/match_items_masking.sql

psql -h localhost -p 5433 -U postgres -c 'create database items_rls_scope'
psql -h localhost -p 5433 -U postgres -d items_rls_scope -v ON_ERROR_STOP=1 \
  -f supabase/tests/items_rls_scope.sql

psql -h localhost -p 5433 -U postgres -c 'create database item_custody_record'
psql -h localhost -p 5433 -U postgres -d item_custody_record -v ON_ERROR_STOP=1 \
  -f supabase/tests/item_custody_record.sql

docker stop biruk-pg
```

## Manual smoke checklist

Run against a staging or production URL with a real office session. The local
`VITE_STAFF_DEV_SESSION` mock is acceptable for counter pages only; it disables
lost-report matching.

- [ ] `/staff/login` accepts the shared office credentials and lands on
      `/staff/intake`; sign-out returns to the login gate.
- [ ] Intake with a photo, name, category, storage location, notes and date
      produces a receipt and makes the item searchable.
- [ ] Cash intake requires the finder details and shows the six-month reward
      date; cash details stay out of public results.
- [ ] Public `/search` handles text, photo, office/date filters and the empty,
      loading and error states.
- [ ] A lost report appears in the custody receipt's possible matches and can
      be dismissed.
- [ ] Release with claimant name and ID reference removes the item from public
      search and shows 404 at `/items/:id`.
- [ ] The holding office can still read the closed-item custody record.
- [ ] `/close-report` never closes on load and is idempotent after confirmation.

## Parked pull requests

These were intentionally not merged for the Sprint 4 release:

| PR | Reason |
| --- | --- |
| #214 | Intake copy rewrite; scope addition, clean but not required. |
| #218 | Dirty branch; lost-report close refactor. |
| #220 | Login-history pagination work; superseded by the Sprint 5 retention and holding-deadline work (#245). Reuse the pagination where it helps. |
| #222 | Dirty branch; staff dashboard search. |
| #223 | Draft terms acceptance work. |
| #224 | Perishable/Food taxonomy; scope addition, clean but not required. |
| #225 | Caption fills Item Name; new intake behaviour, not required. |

#213 proceeds without waiting on the Security Office: the office does not use
formal categories, so #213 defines the taxonomy and the office reviews the
draft. #202 needs rework after the next-sprint notes/inclusion decision.

## Deployment steps

### 1. Web

```bash
git checkout main
git pull origin main
cd web
npm ci
npm run lint
npm test
npm run build
```

Build with:

```bash
VITE_SUPABASE_URL=https://vwegcexuyznfsbgzurxa.supabase.co
VITE_SUPABASE_ANON_KEY=<anon-key>
VITE_AI_SERVICE_URL=https://<ai-service-host>
```

Upload `web/dist` to the static host and configure an SPA fallback
(`/* /index.html 200` or the host equivalent).

**Never set `VITE_STAFF_DEV_SESSION=true` in production.** Do not set
`VITE_STAFF_OFFICE_ID` or `VITE_STAFF_OFFICE_NAME` in production either.

### 2. Supabase

Take a database snapshot before applying migrations.

```bash
supabase link --project-ref vwegcexuyznfsbgzurxa
supabase migration list --linked
supabase db push
supabase functions deploy provision-office reset-office-credentials \
  --project-ref vwegcexuyznfsbgzurxa
supabase secrets set \
  SUPABASE_URL=https://vwegcexuyznfsbgzurxa.supabase.co \
  SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
```

Confirm the public `item-photos` bucket exists (WebP only, 2 MB, anon INSERT and
public SELECT). It is defined in `ai-service/supabase/schema.sql`, not in a
migration, so a fresh environment needs it created explicitly.

### 3. AI service

```bash
cd ai-service
python3 -m venv venv
venv/bin/pip install -r requirements.txt
venv/bin/uvicorn main:app --host 0.0.0.0 --port 8000
```

Use the host's `$PORT` when required. Confirm `GET /health`, then warm the text
and caption models with one request each.

### 4. Post-deploy smoke

- `/health` and `/` respond.
- Staff login, intake, search and release follow the manual checklist above.
- A released item is absent from public search and `/items/:id`.
- Cash and document rows do not expose title, photo or amount publicly.

## Rollback

1. Keep the previous `web/dist` artifact and redeploy it first; the frontend is
   the fastest rollback.
2. Snapshot Supabase before `db push`. Migrations are forward-only; restore the
   snapshot if a schema change must be undone.
3. Keep the previous AI service process or image. The web client already
   degrades when the AI service is unavailable, but search quality drops.
4. Re-run the smoke checklist after any rollback.
