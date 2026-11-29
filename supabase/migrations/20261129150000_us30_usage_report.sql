-- US-30: per-office usage report for the central admin.
--
-- get_usage_report shipped with the initial schema.sql but never had a
-- migration, and it credited every count to the item's current holding office,
-- read released_at as a UTC date and had no paid-to-finder column. This
-- migration replaces it so each count lands on the office that did the action,
-- on the Asia/Manila calendar day it happened:
--
--   items_logged          date_received in range        -> logging_office_id
--   items_released        status 'released', released_at -> releasing_office_id
--   items_paid_to_finder  status 'paid_to_finder',
--                         finder_payout_at              -> finder_payout_by
--   items_currently_held  status 'held' right now        -> holding_office_id
--
-- Cash paid to the finder (US-34) has its own status, so it is never counted
-- as released to the owner. An Art. 720 owner claim is a release to the owner.
-- "Currently held" is a live snapshot, not "held at the end of the range":
-- transfers keep no history, so a past holding office cannot be known.
--
-- The report returns counts only: no claimant, finder, ID or cash detail.
-- The parameters are unchanged; US-29 (web/src/lib/usageReport.js) still reads
-- office_id and items_currently_held. The unused avg_days_held column is
-- dropped, which changes the return type, hence drop + create.

drop function if exists public.get_usage_report(date, date, text);

create or replace function public.get_usage_report(
    p_start_date date,
    p_end_date date,
    p_office_id text default null
)
returns table (
    office_id text,
    office_name text,
    items_logged bigint,
    items_released bigint,
    items_paid_to_finder bigint,
    items_currently_held bigint
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    -- The report spans every office, so it is reserved for the central admin.
    -- The role check runs before validation so non-admins get one answer.
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can view the usage report.'
            using errcode = '42501';
    end if;

    if p_start_date is null or p_end_date is null or p_start_date > p_end_date then
        raise exception 'The report needs a start date on or before its end date.'
            using errcode = '22023';
    end if;

    -- One scalar count per column, so the four office attributions never
    -- multiply each other through a shared join.
    return query
        select
            o.id,
            o.name,
            (
                select count(*)
                from public.items i
                where i.logging_office_id = o.id
                  and i.date_received between p_start_date and p_end_date
            ),
            (
                select count(*)
                from public.items i
                where i.releasing_office_id = o.id
                  and i.status = 'released'
                  and (i.released_at at time zone 'Asia/Manila')::date
                      between p_start_date and p_end_date
            ),
            (
                select count(*)
                from public.items i
                where i.finder_payout_by = o.id
                  and i.status = 'paid_to_finder'
                  and (i.finder_payout_at at time zone 'Asia/Manila')::date
                      between p_start_date and p_end_date
            ),
            (
                select count(*)
                from public.items i
                where i.holding_office_id = o.id
                  and i.status = 'held'
            )
        from public.offices o
        where p_office_id is null or o.id = p_office_id
        order by o.name;
end;
$$;

revoke all on function public.get_usage_report(date, date, text)
    from public, anon;
grant execute on function public.get_usage_report(date, date, text)
    to authenticated;
