-- #208: fixed 30-day retention and 10-row pages for login history.
--
-- The read RPC returned up to 500 rows with no offset, so the admin page had to
-- load everything and slice in the browser. Retention was an admin-selectable
-- 30/90/180/365 days. Both are now fixed:
--
--   * nothing older than 30 days is returned, and a statement-level trigger
--     removes expired rows whenever a new attempt is written;
--   * the read RPC takes p_limit/p_offset, defaults to one page of 10 and
--     returns total_count so the page indicator is exact without a second call.
--
-- The admin guard, SECURITY DEFINER, fixed search path, filters and grants are
-- unchanged. The office filter stays in place on purpose: removing it belongs
-- to #191, which makes the Security Office the only office.

-- ----------------------------------------------------------------------------
-- Read path: one page plus the total matching count.
--
-- Adding a column to RETURNS TABLE changes the function's row type, and
-- Postgres refuses `create or replace` across a row-type change (42P13). Drop
-- the seven-argument signature first; the grants below recreate its privileges.
-- ----------------------------------------------------------------------------
drop function if exists public.admin_list_login_history(
    text, text, text, timestamptz, timestamptz, int, text
);

create or replace function public.admin_list_login_history(
    p_office_id text default null,
    p_search    text default null,
    p_status    text default null,
    p_date_from timestamptz default null,
    p_date_to   timestamptz default null,
    p_limit     int default 10,
    p_offset    int default 0,
    p_role      text default null
)
returns table (
    id             uuid,
    occurred_at    timestamptz,
    account_label  text,
    office_id      text,
    role           text,
    status         text,
    failure_reason text,
    device_info    text,
    total_count    bigint
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    v_search text := nullif(btrim(coalesce(p_search, '')), '');
begin
    -- The role is re-checked here, not trusted from the page. A signed-out
    -- caller has no role claim, so every non-admin path raises the same 42501.
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can view login history.'
            using errcode = '42501';
    end if;

    return query
        select lh.id,
               lh.occurred_at,
               lh.account_label,
               lh.office_id,
               lh.role,
               lh.status,
               lh.failure_reason,
               lh.device_info,
               -- Window count runs before LIMIT/OFFSET, so each row carries
               -- the filtered total.
               count(*) over () as total_count
        from public.login_history lh
        where (p_office_id is null or lh.office_id = p_office_id)
          and (p_role is null or lh.role = p_role)
          -- position() keeps a typed % or _ literal instead of a wildcard.
          and (v_search is null
               or position(lower(v_search) in lower(lh.account_label)) > 0)
          and (p_status is null or lh.status = p_status)
          and (p_date_from is null or lh.occurred_at >= p_date_from)
          and (p_date_to is null or lh.occurred_at <= p_date_to)
          -- The retention window holds even if the trigger has not fired yet.
          and lh.occurred_at >= now() - interval '30 days'
        order by lh.occurred_at desc, lh.id desc
        limit least(greatest(coalesce(p_limit, 10), 1), 100)
        offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

revoke all on function public.admin_list_login_history(
    text, text, text, timestamptz, timestamptz, int, int, text
) from public, anon;
grant execute on function public.admin_list_login_history(
    text, text, text, timestamptz, timestamptz, int, int, text
) to authenticated;


-- ----------------------------------------------------------------------------
-- Retention: remove rows past the fixed window on the next write.
--
-- A statement-level trigger keeps the delete out of record_login_attempt, so
-- the rate-limit buckets and the IP-first order are untouched. The delete is an
-- index range over login_history_occurred_at_idx and only runs when a row is
-- appended, so an idle site keeps its old rows until the next sign-in.
-- ----------------------------------------------------------------------------
create or replace function public.prune_login_history_retention()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    delete from public.login_history lh
     where lh.occurred_at < now() - interval '30 days';
    return null;
end;
$$;

revoke all on function public.prune_login_history_retention()
    from public, anon, authenticated, service_role;

drop trigger if exists login_history_retention_30d on public.login_history;
create trigger login_history_retention_30d
    after insert on public.login_history
    for each statement
    execute function public.prune_login_history_retention();


-- ----------------------------------------------------------------------------
-- Manual prune: the same fixed window, with no parameter to configure.
--
-- The audit row still records the window, now always 30, so the trail explains
-- what was deleted without letting a caller ask for 90 days again.
-- ----------------------------------------------------------------------------
drop function if exists public.admin_prune_login_history(integer);

create or replace function public.admin_prune_login_history()
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_deleted bigint;
begin
    -- Same guard as admin_list_login_history: signed-out and non-admin callers
    -- receive one identical 42501.
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can prune login history.'
            using errcode = '42501';
    end if;

    delete from public.login_history lh
     where lh.occurred_at < now() - interval '30 days';

    get diagnostics v_deleted = row_count;

    -- Written in the same transaction as the delete: if the audit insert
    -- fails, the prune rolls back instead of deleting untraceable rows.
    insert into public.login_history_prune_audit (pruned_by, retain_days, deleted_count)
    values (auth.uid(), 30, v_deleted);

    return v_deleted;
end;
$$;

revoke all on function public.admin_prune_login_history()
    from public, anon;
grant execute on function public.admin_prune_login_history()
    to authenticated;
