-- US-44: counter review of open lost reports.
--
-- Two gaps from the Dec 4 UAT. First, the counter had no way to see the
-- citywide queue of still-open lost reports, so spam, duplicates and mismatched
-- reports kept flagging at intake. Second, a staff closure recorded no reason.
--
-- The list RPC projects only what the queue renders: ref_code, date lost, area,
-- description, the optional photo and the date filed. contact_info is
-- staff-visible PII and close_key is a bearer secret, so neither is selected;
-- the table still has no SELECT policy, which is why this stays an RPC.

alter table public.lost_reports
    add column if not exists close_reason text,
    add column if not exists close_note text;

-- The column checks are added separately from the columns so re-running the
-- migration on a database that already has them is still safe.
alter table public.lost_reports
    drop constraint if exists lost_reports_close_reason_check,
    add constraint lost_reports_close_reason_check
        check (
            close_reason is null
            or close_reason in ('claimed', 'invalid', 'duplicate', 'other')
        );

alter table public.lost_reports
    drop constraint if exists lost_reports_close_note_check,
    add constraint lost_reports_close_note_check
        check (
            close_note is null
            or char_length(btrim(close_note)) between 1 and 280
        );

-- The queue reads only open rows, newest first.
create index if not exists lost_reports_open_created_idx
on public.lost_reports (created_at desc)
where status = 'open';


-- ============================================================================
-- 13c-i. OPEN LOST-REPORT QUEUE (US-44)
-- ============================================================================
create or replace function public.staff_list_open_lost_reports()
returns table (
    id          uuid,
    ref_code    text,
    description text,
    image_url   text,
    area_route  text,
    date_lost   date,
    created_at  timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin'
       and not exists (
           select 1
           from public.offices o
           where o.auth_user_id = auth.uid()
             and o.status = 'active'
       ) then
        raise exception 'Only signed-in counter staff can list lost reports.'
            using errcode = '42501';
    end if;

    -- Every office sees the same queue: a report filed near one counter is
    -- just as likely to be closed at another. A closed row leaves the queue
    -- because status and closed_at move together, never one without the other.
    return query
        select lr.id,
               lr.ref_code,
               lr.description,
               lr.image_url,
               lr.area_route,
               lr.date_lost,
               lr.created_at
        from public.lost_reports lr
        where lr.status = 'open'
          and lr.closed_at is null
        order by lr.created_at desc, lr.ref_code desc;
end;
$$;

revoke all on function public.staff_list_open_lost_reports() from public, anon;
grant execute on function public.staff_list_open_lost_reports() to authenticated;


-- ============================================================================
-- 13c-ii. STAFF CLOSE WITH A REASON (US-44)
--
-- Replaces the one-argument form, which recorded no reason. The old signature
-- is dropped so PostgREST sees a single candidate and cannot answer with an
-- overload-ambiguity error.
-- ============================================================================
drop function if exists public.staff_close_lost_report(text);

create or replace function public.staff_close_lost_report(
    p_ref_code text,
    p_reason   text,
    p_note     text default null
)
returns table (ref_code text, status text, closed_at timestamptz)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_ref_code  text := upper(btrim(coalesce(p_ref_code, '')));
    v_reason    text := lower(btrim(coalesce(p_reason, '')));
    v_note      text := nullif(btrim(coalesce(p_note, '')), '');
    v_id        uuid;
    v_status    text;
    v_closed_at timestamptz;
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin'
       and not exists (
           select 1
           from public.offices o
           where o.auth_user_id = auth.uid()
             and o.status = 'active'
       ) then
        raise exception 'Only signed-in counter staff can close lost reports.'
            using errcode = '42501';
    end if;

    if v_ref_code = '' then
        raise exception 'A reference code is required.' using errcode = '22023';
    end if;

    if v_reason not in ('claimed', 'invalid', 'duplicate', 'other') then
        raise exception 'Choose a close reason: claimed, invalid, duplicate or other.'
            using errcode = '22023';
    end if;

    if v_reason = 'other' and v_note is null then
        raise exception 'A short note is required when the reason is other.'
            using errcode = '22023';
    end if;

    if v_note is not null and char_length(v_note) > 280 then
        raise exception 'The close note cannot be longer than 280 characters.'
            using errcode = '22023';
    end if;

    select lr.id, lr.status, lr.closed_at
      into v_id, v_status, v_closed_at
    from public.lost_reports lr
    where lr.ref_code = v_ref_code
    for update;

    if not found then
        raise exception 'No lost report found for that reference code.'
            using errcode = 'P0002';
    end if;

    -- Only 'open' may change. Closed is idempotent, and resolved /
    -- closed_by_user keep their status and original audit fields, so a second
    -- counter cannot overwrite the first closure's reason.
    if v_status <> 'open' then
        return query select v_ref_code, v_status, v_closed_at;
        return;
    end if;

    update public.lost_reports
       set status = 'closed',
           closed_at = timezone('utc'::text, now()),
           closed_by = 'staff',
           close_reason = v_reason,
           close_note = v_note
     where lost_reports.id = v_id
       and lost_reports.status = 'open'
    returning lost_reports.closed_at into v_closed_at;

    return query select v_ref_code, 'closed'::text, v_closed_at;
end;
$$;

revoke all on function public.staff_close_lost_report(text, text, text)
    from public, anon;
grant execute on function public.staff_close_lost_report(text, text, text)
    to authenticated;
