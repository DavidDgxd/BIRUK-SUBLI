-- US-43: real-Postgres checks for handler names on receive/release/payout.
-- Each save RPC rejects a blank or over-80-character handler name (22023),
-- stores the trimmed name, and get_item_custody_record returns the names to
-- the holding office only.
-- Run: psql -h localhost -p 5433 -U postgres -v ON_ERROR_STOP=1 -f supabase/tests/handler_names.sql
\set ON_ERROR_STOP on

create extension if not exists vector;

do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then execute 'create role anon nologin'; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'create role authenticated nologin'; end if;
end $$;

-- Stand-in for Supabase Auth: the caller comes from the claim PostgREST sets.
create schema if not exists auth;
create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create function auth.jwt() returns jsonb language sql stable as $$
    select '{}'::jsonb
$$;

create table public.offices (
    id text primary key, name text not null, status text not null default 'active',
    auth_user_id uuid, counter_hours text, address text
);
create sequence items_ref_seq start 100;
create table public.items (
    id uuid primary key default gen_random_uuid(),
    ref_code text unique not null default ('BS-' || lpad(nextval('items_ref_seq')::text, 4, '0')),
    title text, description text, category text,
    status text, image_url text, date_received date,
    holding_office_id text references public.offices(id),
    logging_office_id text references public.offices(id),
    storage_location text, embedding vector(512), text_embedding vector(384),
    image_embedding vector(512), is_cash boolean default false, cash_amount numeric(10, 2),
    finder_name text, finder_contact text, ai_caption text,
    releasing_office_id text references public.offices(id),
    claimant_name text, claimant_id_ref text, release_notes text, released_at timestamptz,
    finder_payout_name text, finder_payout_id_type text, finder_payout_id_last4 text,
    finder_payout_receipt_no text, finder_payout_amount numeric(10, 2),
    finder_payout_by text references public.offices(id), finder_payout_at timestamptz,
    pending_payout_cancelled_at timestamptz,
    pending_payout_cancelled_by text references public.offices(id),
    pending_payout_cancel_reason text,
    one_tenth_reward_amount numeric(10, 2), one_tenth_reward_receipt_no text,
    reward_date date, created_at timestamptz default now(),
    updated_at timestamptz default now()
);
create table public.found_reports (
    id uuid primary key, status text not null default 'pending'
);

-- The #231 helper must exist first: the merged submit_staff_custody calls it.
\ir ../migrations/20261210120000_issue231_contact_format.sql
\ir ../migrations/20261210160000_us43_handler_names.sql

insert into public.offices (id, name, status, auth_user_id) values
    ('UB_SECURITY', 'University of Baguio Security Office', 'active', '00000000-0000-0000-0000-00000000000a'),
    ('UB_LIBRARY', 'University of Baguio Library', 'active', '00000000-0000-0000-0000-00000000000b');

create function pg_temp.as_user(p_sub text) returns void language sql as $$
    select set_config('request.jwt.claim.sub', coalesce(p_sub, ''), true)
$$;

create function pg_temp.intake_state(p_name text) returns text language plpgsql as $$
begin
    perform * from public.submit_staff_custody(
        p_office_id => 'UB_SECURITY', p_title => 'Brown envelope',
        p_description => 'Brown envelope with a rubber band.',
        p_storage_location => 'Locker 1, Bin A',
        p_image_url => 'https://example.test/envelope.webp',
        p_category => 'General', p_received_by_name => p_name);
    return 'ok';
exception when others then
    return sqlstate;
end $$;

create function pg_temp.release_state(p_id uuid, p_name text) returns text language plpgsql as $$
begin
    perform public.release_item_at_counter(
        p_id, 'UB_SECURITY', 'Maria Santos', 'UMID-4921', null, null, null, p_name);
    return 'ok';
exception when others then
    return sqlstate;
end $$;

create function pg_temp.payout_state(p_id uuid, p_name text) returns text language plpgsql as $$
begin
    perform public.release_cash_reward_to_finder(
        p_id, 'Ana Reyes', 'Student ID', '0042', 'OR-719-0088', p_name);
    return 'ok';
exception when others then
    return sqlstate;
end $$;

create function pg_temp.record_state(p_id uuid) returns text language plpgsql as $$
begin
    perform * from public.get_item_custody_record(p_id);
    return 'ok';
exception when others then
    return sqlstate;
end $$;

do $$
declare
    v_long text := repeat('x', 81);
    v_state text;
    v_item uuid;
    v_cash uuid := '55555555-5555-5555-5555-555555555502';
begin
    -- Intake: missing, blank and over-long names rejected; a name is stored
    -- trimmed.
    v_state := pg_temp.intake_state(null);
    if v_state <> '22023' then raise exception 'intake without a name accepted (state=%)', v_state; end if;
    v_state := pg_temp.intake_state('   ');
    if v_state <> '22023' then raise exception 'intake with a blank name accepted (state=%)', v_state; end if;
    v_state := pg_temp.intake_state(v_long);
    if v_state <> '22023' then raise exception 'intake with an over-long name accepted (state=%)', v_state; end if;
    v_state := pg_temp.intake_state('  Rosa Reyes  ');
    if v_state <> 'ok' then raise exception 'intake with a name rejected (state=%)', v_state; end if;
    if not exists (select 1 from public.items where received_by_name = 'Rosa Reyes') then
        raise exception 'received-by name not stored trimmed';
    end if;
    select id into v_item from public.items where received_by_name = 'Rosa Reyes' limit 1;

    -- Release: the holding office records who released the item.
    perform pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
    v_state := pg_temp.release_state(v_item, null);
    if v_state <> '22023' then raise exception 'release without a name accepted (state=%)', v_state; end if;
    v_state := pg_temp.release_state(v_item, v_long);
    if v_state <> '22023' then raise exception 'release with an over-long name accepted (state=%)', v_state; end if;
    v_state := pg_temp.release_state(v_item, ' Juan Dela Cruz ');
    if v_state <> 'ok' then raise exception 'release with a name rejected (state=%)', v_state; end if;
    if (select released_by_name from public.items where id = v_item) <> 'Juan Dela Cruz' then
        raise exception 'released-by name not stored trimmed';
    end if;

    -- Payout: a past-due held cash item records who paid it out.
    insert into public.items (id, ref_code, title, category, status, holding_office_id,
        is_cash, cash_amount, reward_date)
    values (v_cash, 'BS-0200', 'Brown envelope', 'Cash', 'held', 'UB_SECURITY',
        true, 5000, current_date - 1);
    v_state := pg_temp.payout_state(v_cash, '  ');
    if v_state <> '22023' then raise exception 'payout without a name accepted (state=%)', v_state; end if;
    v_state := pg_temp.payout_state(v_cash, v_long);
    if v_state <> '22023' then raise exception 'payout with an over-long name accepted (state=%)', v_state; end if;
    v_state := pg_temp.payout_state(v_cash, 'Juan Dela Cruz');
    if v_state <> 'ok' then raise exception 'payout with a name rejected (state=%)', v_state; end if;
    if (select finder_payout_by_name from public.items where id = v_cash) <> 'Juan Dela Cruz' then
        raise exception 'paid-out-by name not stored';
    end if;

    -- Custody record: the holding office reads all three names; another
    -- active office is refused.
    if pg_temp.record_state(v_item) <> 'ok' then raise exception 'holding office cannot read its record'; end if;
    if not exists (
        select 1 from public.get_item_custody_record(v_item)
        where received_by_name = 'Rosa Reyes' and released_by_name = 'Juan Dela Cruz'
    ) then raise exception 'custody record did not return the handler names'; end if;
    perform pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
    if pg_temp.record_state(v_item) <> '42501' then raise exception 'other office read the custody record'; end if;

    -- Public item page: signed-in staff see who received the item, anon
    -- gets null on the same held row.
    insert into public.items (id, ref_code, title, category, status, holding_office_id, received_by_name)
    values ('55555555-5555-5555-5555-555555555503', 'BS-0201', 'Blue umbrella', 'General',
        'held', 'UB_SECURITY', 'Rosa Reyes');
    perform pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
    if (select received_by_name from public.get_item_public('55555555-5555-5555-5555-555555555503')) <> 'Rosa Reyes' then
        raise exception 'staff did not see the received-by name on the item page';
    end if;
    perform pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
    if exists (select 1 from public.get_item_public('55555555-5555-5555-5555-555555555503') where received_by_name is not null) then
        raise exception 'other office saw the received-by name on the item page';
    end if;
    perform pg_temp.as_user('');
    if exists (select 1 from public.get_item_public('55555555-5555-5555-5555-555555555503') where received_by_name is not null) then
        raise exception 'anon saw the received-by name on the public item page';
    end if;
    if not exists (select 1 from public.get_item_public('55555555-5555-5555-5555-555555555503')) then
        raise exception 'anon lost the public item page row entirely';
    end if;
end $$;

\echo 'handler_names: all checks passed'
