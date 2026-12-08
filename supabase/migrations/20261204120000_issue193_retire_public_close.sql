-- Issue #193: retire the public self-close path.
--
-- US-33 handed every citizen a private /close-report?ref=…&key=… bearer link.
-- That put a long-lived secret in the public confirmation, in chat history and
-- in shared screenshots, and made closing a report (deleting matches, stopping
-- contact) reachable by anyone who saw the link. Closure now goes through the
-- counter: the citizen quotes the ref_code and staff close it with
-- staff_lookup_lost_report + staff_close_lost_report.
--
-- This migration, in order:
--   1. drops the public close RPC so no anon/authenticated caller can close a
--      report with a key (the grant goes with the function);
--   2. drops the close_key column, so no key is stored and a fallback RPC
--      cannot be re-created against it (Postgres drops the column's unique
--      index and check constraint with it);
--   3. keeps closed_by readable as 'staff' or the historical 'self' (the only
--      writers now are the staff RPCs), preserving old audit rows instead of
--      rewriting them;
--   4. re-creates submit_lost_report returning only ref_code (no close_key),
--      keeping the past-30-day lower bound added on main.
--
-- It does NOT edit the applied US-33 migrations; it supersedes them. The
-- staff close RPCs from 20261115120100 are untouched and stay the supported
-- path. Reports already closed keep their status, closed_at and audit fields.

-- ----------------------------------------------------------------------------
-- 1. No public endpoint may accept a close key.
-- Drops the function and, with it, the anon/authenticated EXECUTE grants.
-- ----------------------------------------------------------------------------
drop function if exists public.close_lost_report_by_key(text, text);

-- ----------------------------------------------------------------------------
-- 2. Stop storing a close key at all. Column, then its unique index and check
-- constraint, so nothing can look a key up even if a function is re-added.
-- ----------------------------------------------------------------------------
alter table public.lost_reports
    drop column if exists close_key;

-- ----------------------------------------------------------------------------
-- 3. Closure is staff-only. No function writes 'self' any more (the keyed
--    close RPC above is gone), but 'self' stays in the check so historical rows
--    keep their original audit attribution instead of being rewritten to
--    'staff'. The constraint is recreated only to state that intent plainly.
-- ----------------------------------------------------------------------------
alter table public.lost_reports
    drop constraint if exists lost_reports_closed_by_check,
    add constraint lost_reports_closed_by_check
        check (closed_by is null or closed_by in ('self', 'staff'));

-- ----------------------------------------------------------------------------
-- 4. Submission receipt is the ref_code only. The signature is unchanged, so
-- only the return contract changes; the return type therefore forces a drop
-- before re-create (Postgres cannot change OUT columns in place).
-- ----------------------------------------------------------------------------
drop function if exists public.submit_lost_report(
    text, text, date, text, text, vector, vector, vector
);

create or replace function public.submit_lost_report(
    p_description     text,
    p_area_route      text,
    p_date_lost       date,
    p_contact_info    text default null,
    p_image_url       text default null,
    p_embedding       vector(512) default null,
    p_text_embedding  vector(384) default null,
    p_image_embedding vector(512) default null
)
returns table (ref_code text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_ref_code text;
begin
    if p_description is null or btrim(p_description) = '' then
        raise exception 'A description is required.' using errcode = '22023';
    end if;
    if p_area_route is null or btrim(p_area_route) = '' then
        raise exception 'An area or route is required.' using errcode = '22023';
    end if;
    if p_date_lost is null then
        raise exception 'A date is required.' using errcode = '22023';
    end if;
    if p_date_lost > (now() at time zone 'Asia/Manila')::date then
        raise exception 'The date cannot be in the future.' using errcode = '22023';
    end if;
    if p_date_lost < (now() at time zone 'Asia/Manila')::date - 30 then
        raise exception 'The date cannot be more than 30 days ago.' using errcode = '22023';
    end if;
    if p_embedding is null then
        raise exception 'An embedding is required.' using errcode = '22023';
    end if;

    insert into public.lost_reports
        (description, area_route, date_lost, contact_info, image_url,
         embedding, text_embedding, image_embedding)
    values
        (btrim(p_description),
         btrim(p_area_route),
         p_date_lost,
         nullif(btrim(coalesce(p_contact_info, '')), ''),
         nullif(btrim(coalesce(p_image_url, '')), ''),
         p_embedding,
         p_text_embedding,
         p_image_embedding)
    returning lost_reports.ref_code into v_ref_code;

    return query select v_ref_code;
end;
$$;

revoke all on function public.submit_lost_report(
    text, text, date, text, text, vector, vector, vector
) from public;
grant execute on function public.submit_lost_report(
    text, text, date, text, text, vector, vector, vector
) to anon, authenticated;
