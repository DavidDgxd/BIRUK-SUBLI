-- Issues #154 and #182: real-Postgres checks for the bucketed login-history
-- rate limit, the IP-first bucket order and the cf-connecting-ip source.
-- Applies the US-37 login-history migrations in order on a stub auth schema,
-- then drives record_login_attempt as anonymous callers from several IPs.
-- Run: psql -h localhost -p 5433 -U postgres -v ON_ERROR_STOP=1 -f supabase/tests/login_history_rate_limit.sql
\set ON_ERROR_STOP on

do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then execute 'create role anon nologin'; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'create role authenticated nologin'; end if;
    -- Roles are cluster-wide, so in CI an earlier test may already have made
    -- this one; the prune-audit migration revokes from it, so a fresh database
    -- needs it too.
    if not exists (select 1 from pg_roles where rolname = 'service_role') then execute 'create role service_role nologin'; end if;
end $$;

-- Minimal stand-ins for Supabase Auth: the session comes from the same GUCs
-- PostgREST sets, so an unset claim is an anonymous caller.
create schema if not exists auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
create table public.offices (
    id text primary key, name text not null, status text not null default 'active', auth_user_id uuid
);

\ir ../migrations/20261126120000_us37_login_history.sql
\ir ../migrations/20261127150000_us37_login_history_hardening.sql
\ir ../migrations/20261127170000_login_history_retention.sql
\ir ../migrations/20261129170000_login_history_bucketed_rate_limit.sql
\ir ../migrations/20261130010000_login_history_prune_audit.sql
\ir ../migrations/20261130030000_login_attempt_ip_first_buckets.sql
\ir ../migrations/20261204121000_login_history_retention_pagination.sql

create function pg_temp.from_ip(p_header text) returns void language sql as $$
    select set_config('request.headers',
        case when p_header is null then '' else json_build_object('x-forwarded-for', p_header)::text end,
        true)
$$;

create function pg_temp.from_edge(p_cf text, p_forwarded text) returns void language sql as $$
    select set_config('request.headers',
        json_build_object('cf-connecting-ip', p_cf, 'x-forwarded-for', p_forwarded)::text, true)
$$;

create function pg_temp.hits(p_bucket text) returns integer language sql as $$
    select coalesce(sum(hits), 0)::int from public.login_attempt_buckets where bucket = p_bucket
$$;

create function pg_temp.kept(p_account text) returns bigint language sql as $$
    select count(*) from public.login_history where account_label = p_account
$$;

-- One transaction, so now() and the one-minute window cannot move mid-test.
do $$
declare
    i int;
    v_total bigint;
begin
    -- 1. Per account: the 11th failure for one label in a minute is dropped.
    perform pg_temp.from_ip('203.0.113.1, 10.0.0.1');
    for i in 1..15 loop
        perform public.record_login_attempt('victim@ubaguio.edu.ph', 'failed', 'invalid_credentials');
    end loop;
    if pg_temp.kept('victim@ubaguio.edu.ph') <> 10 then
        raise exception 'per-account cap kept % rows, expected 10', pg_temp.kept('victim@ubaguio.edu.ph');
    end if;

    -- 2. Per IP: one source rotating account names stops at 30 rows. The ten
    -- kept attempts above used ten IP slots (the five the account cap dropped
    -- gave theirs back), so 20 more fit.
    if pg_temp.hits('ip:' || md5('203.0.113.1')) <> 10 then
        raise exception 'account-capped attempts spent IP slots: % hits', pg_temp.hits('ip:' || md5('203.0.113.1'));
    end if;
    for i in 1..40 loop
        perform public.record_login_attempt('rotating-' || i || '@example.com', 'failed', 'invalid_credentials');
    end loop;
    select count(*) into v_total from public.login_history where account_label like 'rotating-%';
    if v_total <> 20 then
        raise exception 'per-IP cap kept % rotating rows, expected 20', v_total;
    end if;
    -- #182: the 20 attempts the full IP bucket dropped never reached an account
    -- bucket, and the full bucket itself stopped counting.
    if exists (select 1 from public.login_attempt_buckets
               where bucket = 'account:' || md5('rotating-25@example.com')) then
        raise exception 'an IP-capped attempt advanced an account bucket';
    end if;
    if pg_temp.hits('ip:' || md5('203.0.113.1')) <> 30 then
        raise exception 'a full IP bucket kept counting: % hits', pg_temp.hits('ip:' || md5('203.0.113.1'));
    end if;

    -- 3. The flood no longer crowds anyone else out: another IP still records.
    perform pg_temp.from_ip('198.51.100.7');
    perform public.record_login_attempt('librarian@ubaguio.edu.ph', 'failed', 'invalid_credentials');
    if pg_temp.kept('librarian@ubaguio.edu.ph') <> 1 then
        raise exception 'a second source was dropped';
    end if;

    -- 4. The capped account stays capped from a new IP.
    perform public.record_login_attempt('victim@ubaguio.edu.ph', 'failed', 'invalid_credentials');
    if pg_temp.kept('victim@ubaguio.edu.ph') <> 10 then
        raise exception 'per-account cap was bypassed by changing IP';
    end if;
    if pg_temp.hits('ip:' || md5('198.51.100.7')) <> 1 then
        raise exception 'the capped account spent the new IP''s budget';
    end if;

    -- 4b. #182: a source whose IP bucket is full cannot spend a bystander's
    -- account budget; the bystander still gets all ten from elsewhere.
    perform pg_temp.from_ip('203.0.113.1');
    for i in 1..5 loop
        perform public.record_login_attempt('bystander@ubaguio.edu.ph', 'failed', 'invalid_credentials');
    end loop;
    if pg_temp.kept('bystander@ubaguio.edu.ph') <> 0
       or pg_temp.hits('account:' || md5('bystander@ubaguio.edu.ph')) <> 0 then
        raise exception 'a saturated IP advanced another account''s bucket';
    end if;
    perform pg_temp.from_ip('198.51.100.7');
    for i in 1..12 loop
        perform public.record_login_attempt('bystander@ubaguio.edu.ph', 'failed', 'invalid_credentials');
    end loop;
    if pg_temp.kept('bystander@ubaguio.edu.ph') <> 10 then
        raise exception 'bystander kept % rows from a clean IP, expected 10', pg_temp.kept('bystander@ubaguio.edu.ph');
    end if;

    -- 4c. #182: cf-connecting-ip wins over x-forwarded-for, so rotating a
    -- forged x-forwarded-for behind the same edge IP does not escape the cap.
    for i in 1..40 loop
        perform pg_temp.from_edge('192.0.2.9', '100.64.0.' || i || ', 10.0.0.1');
        perform public.record_login_attempt('edge-' || i || '@example.com', 'failed', 'invalid_credentials');
    end loop;
    select count(*) into v_total from public.login_history where account_label like 'edge-%';
    if v_total <> 30 then
        raise exception 'cf-connecting-ip cap kept % rows, expected 30', v_total;
    end if;
    if pg_temp.hits('ip:' || md5('192.0.2.9')) <> 30
       or exists (select 1 from public.login_attempt_buckets where bucket = 'ip:' || md5('100.64.0.1')) then
        raise exception 'the forged x-forwarded-for was bucketed instead of cf-connecting-ip';
    end if;
    -- A blank cf-connecting-ip falls back to the first x-forwarded-for entry.
    perform pg_temp.from_edge('  ', '198.51.100.99, 10.0.0.1');
    perform public.record_login_attempt('fallback@example.com', 'failed', 'invalid_credentials');
    if pg_temp.hits('ip:' || md5('198.51.100.99')) <> 1 then
        raise exception 'a blank cf-connecting-ip did not fall back to x-forwarded-for';
    end if;

    -- 5. No header (or unreadable JSON): only the account bucket applies.
    perform pg_temp.from_ip(null);
    perform public.record_login_attempt('no-header@example.com', 'failed', 'invalid_credentials');
    perform set_config('request.headers', '{not json', true);
    perform public.record_login_attempt('bad-header@example.com', 'failed', 'invalid_credentials');
    if pg_temp.kept('no-header@example.com') <> 1 or pg_temp.kept('bad-header@example.com') <> 1 then
        raise exception 'a missing or malformed header blocked the write';
    end if;

    -- 6. Buckets hold hashes only: no raw IP or account label is stored.
    if exists (select 1 from public.login_attempt_buckets
               where bucket like '%203.0.113.1%' or bucket like '%victim%') then
        raise exception 'a raw IP or account label reached the bucket table';
    end if;
    if not exists (select 1 from public.login_attempt_buckets where bucket = 'ip:' || md5('203.0.113.1')) then
        raise exception 'the first x-forwarded-for entry was not used as the IP bucket';
    end if;

    -- 7. A signed-in caller's failure is never rate-limited or bucketed.
    insert into auth.users values ('00000000-0000-0000-0000-000000000001');
    perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
    perform pg_temp.from_ip('203.0.113.1');
    for i in 1..12 loop
        perform public.record_login_attempt('victim@ubaguio.edu.ph', 'failed', 'inactive_office');
    end loop;
    if (select count(*) from public.login_history
         where account_label = 'victim@ubaguio.edu.ph' and failure_reason = 'inactive_office') <> 12 then
        raise exception 'signed-in failures were rate-limited';
    end if;
    perform set_config('request.jwt.claim.sub', '', true);

    -- 8. Shared ceiling: past 1,000 anonymous rows a minute, nothing is kept.
    insert into public.login_history (account_label, role, status, failure_reason)
    select 'flood-' || g, 'unknown', 'failed', 'auth_error' from generate_series(1, 1000) g;
    perform pg_temp.from_ip('192.0.2.50');
    perform public.record_login_attempt('after-ceiling@example.com', 'failed', 'invalid_credentials');
    if pg_temp.kept('after-ceiling@example.com') <> 0 then
        raise exception 'the shared ceiling did not hold';
    end if;

    -- 9. Old windows are pruned on the next write.
    insert into public.login_attempt_buckets values ('ip:stale', now() - interval '10 minutes', 99);
    delete from public.login_history where account_label like 'flood-%';
    perform public.record_login_attempt('prune-trigger@example.com', 'failed', 'invalid_credentials');
    if exists (select 1 from public.login_attempt_buckets where bucket = 'ip:stale') then
        raise exception 'stale bucket windows were not pruned';
    end if;
end $$;

-- #208: fixed 30-day retention and 10-row pages. The trigger is disabled
-- while old rows are planted, so the read path can be shown to hide them even
-- when the prune has not run yet.
do $$
declare
    v_rows bigint;
    v_total bigint;
    v_label text;
begin
    delete from public.login_history;

    -- The admin guard reads the same claim PostgREST sets.
    perform set_config(
        'request.jwt.claims',
        json_build_object(
            'app_metadata', json_build_object('role', 'central_admin')
        )::text,
        true
    );

    alter table public.login_history
        disable trigger login_history_retention_30d;

    insert into public.login_history (occurred_at, account_label, role, status)
    select now() - make_interval(mins => g), 'page-' || g, 'office_staff', 'success'
      from generate_series(0, 24) g;

    insert into public.login_history (occurred_at, account_label, role, status)
    values
      (now() - interval '30 days' + interval '1 minute',
       'boundary-kept', 'office_staff', 'success'),
      (now() - interval '31 days',
       'boundary-old', 'office_staff', 'success');

    -- Page 1: ten newest rows, with the whole result counted on every row.
    select count(*), min(total_count) into v_rows, v_total
      from public.admin_list_login_history(p_limit => 10, p_offset => 0);
    if v_rows <> 10 or v_total <> 26 then
        raise exception '#208 page 1 returned % rows, total %', v_rows, v_total;
    end if;

    select account_label into v_label
      from public.admin_list_login_history(p_limit => 1, p_offset => 0);
    if v_label <> 'page-0' then
        raise exception '#208 newest row was % not page-0', v_label;
    end if;

    -- Last page holds the remaining six rows.
    select count(*), min(total_count) into v_rows, v_total
      from public.admin_list_login_history(p_limit => 10, p_offset => 20);
    if v_rows <> 6 or v_total <> 26 then
        raise exception '#208 last page returned % rows, total %', v_rows, v_total;
    end if;

    -- Past the last page is an empty page, not an error.
    select count(*) into v_rows
      from public.admin_list_login_history(p_limit => 10, p_offset => 30);
    if v_rows <> 0 then
        raise exception '#208 past-end page returned % rows', v_rows;
    end if;

    -- 30/31-day boundary: the 31-day row is never returned, even by search,
    -- while the row just inside the window is.
    select count(*) into v_rows
      from public.admin_list_login_history(p_search => 'boundary-old');
    if v_rows <> 0 then
        raise exception '#208 returned a row older than 30 days';
    end if;
    select count(*) into v_rows
      from public.admin_list_login_history(p_search => 'boundary-kept');
    if v_rows <> 1 then
        raise exception '#208 hid a row inside the 30-day window';
    end if;

    -- With the trigger back on, one write prunes the 31-day row and keeps the
    -- row inside the window.
    alter table public.login_history
        enable trigger login_history_retention_30d;
    insert into public.login_history (account_label, role, status)
    values ('trigger-write', 'unknown', 'failed');
    if exists (select 1 from public.login_history where account_label = 'boundary-old') then
        raise exception '#208 retention trigger did not prune the 31-day row';
    end if;
    if not exists (select 1 from public.login_history where account_label = 'boundary-kept') then
        raise exception '#208 retention trigger pruned a row inside 30 days';
    end if;

    -- The manual prune uses the same fixed window and audits that value.
    alter table public.login_history
        disable trigger login_history_retention_30d;
    insert into public.login_history (occurred_at, account_label, role, status)
    values (now() - interval '31 days', 'manual-old', 'unknown', 'failed');
    alter table public.login_history
        enable trigger login_history_retention_30d;

    if public.admin_prune_login_history() <> 1 then
        raise exception '#208 manual prune did not remove exactly one old row';
    end if;
    if not exists (
        select 1 from public.login_history_prune_audit
         where retain_days = 30 and deleted_count = 1
    ) then
        raise exception '#208 manual prune did not record the fixed 30-day window';
    end if;
end $$;

\echo 'login_history_rate_limit: all checks passed'
