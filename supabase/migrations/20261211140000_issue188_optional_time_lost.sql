-- Issue 188: optional time lost on the public lost-report form.
--
-- lost_reports stored date_lost only, so a citizen could not narrow down when
-- on that day the item went missing. This migration, in order:
--   1. adds a nullable time_lost column, so every existing row and every
--      report submitted without a time keeps time_lost = null;
--   2. extends submit_lost_report with a trailing p_time_lost default null and
--      stores it as-is (no validation beyond Postgres accepting a time);
--   3. drops and re-creates staff_lookup_lost_report so the counter panel can
--      show the time. Postgres cannot change a set-returning table's OUT
--      columns in place, so the function is dropped before it is re-created,
--      and its grants are re-applied (drops take the grants with them).
--
-- It does not edit the earlier migrations. It supersedes the submit_lost_report
-- and staff_lookup_lost_report definitions shipped by
-- 20261204120000_issue193_retire_public_close.sql, preserving the 30-day window
-- from 20261204101408_lost_report_30_day_window.sql and the contact guard from
-- 20261210120000_issue231_contact_format.sql. The date rules are unchanged: the
-- time is not coupled to the future-date check.

-- ----------------------------------------------------------------------------
-- 1. Optional time of day. Null means "not given" and is what the form sends
--    when the field is left blank.
-- ----------------------------------------------------------------------------
alter table public.lost_reports
    add column if not exists time_lost time;

-- ----------------------------------------------------------------------------
-- 2. Submission accepts an optional time as a trailing defaulted argument, so
--    a client that does not send it (or sends null) still stores null. The
--    return contract stays ref_code only, so the old signature is dropped first.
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
    p_image_embedding vector(512) default null,
    p_time_lost       time default null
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
    if p_contact_info is not null and btrim(p_contact_info) <> ''
        and not public.is_valid_contact(p_contact_info) then
        raise exception 'Enter a valid email address or mobile number.'
            using errcode = '22023';
    end if;
    if p_embedding is null then
        raise exception 'An embedding is required.' using errcode = '22023';
    end if;

    insert into public.lost_reports
        (description, area_route, date_lost, time_lost, contact_info, image_url,
         embedding, text_embedding, image_embedding)
    values
        (btrim(p_description),
         btrim(p_area_route),
         p_date_lost,
         p_time_lost,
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
    text, text, date, text, text, vector, vector, vector, time
) from public;
grant execute on function public.submit_lost_report(
    text, text, date, text, text, vector, vector, vector, time
) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Staff counter lookup returns the reported time so the closure panel can
--    show it. The projection is still the whole contract with the counter UI:
--    no contact_info, and time_lost is null when the citizen did not give one.
-- ----------------------------------------------------------------------------
drop function if exists public.staff_lookup_lost_report(text);

create or replace function public.staff_lookup_lost_report(p_ref_code text)
returns table (
    ref_code    text,
    description text,
    area_route  text,
    date_lost   date,
    time_lost   time,
    status      text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    v_ref_code text := upper(btrim(coalesce(p_ref_code, '')));
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin'
       and not exists (
           select 1
           from public.offices o
           where o.auth_user_id = auth.uid()
             and o.status = 'active'
       ) then
        raise exception 'Only signed-in counter staff can look up lost reports.'
            using errcode = '42501';
    end if;

    if v_ref_code = '' then
        return;
    end if;

    -- The projection is the whole contract with the counter UI: no contact_info,
    -- so a compromised staff session cannot harvest PII with this call alone.
    return query
        select lr.ref_code,
               lr.description,
               lr.area_route,
               lr.date_lost,
               lr.time_lost,
               lr.status
        from public.lost_reports lr
        where lr.ref_code = v_ref_code;
end;
$$;

revoke all on function public.staff_lookup_lost_report(text) from public, anon;
grant execute on function public.staff_lookup_lost_report(text) to authenticated;
