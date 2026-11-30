-- Issue #158: real-Postgres checks for get_item_custody_record.
-- Only the active office holding a paid-out or released item can read its
-- record; everyone else gets 42501, and live items return nothing.
-- Run: psql -h localhost -p 5433 -U postgres -v ON_ERROR_STOP=1 -f supabase/tests/item_custody_record.sql
\set ON_ERROR_STOP on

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

create table public.offices (
    id text primary key, name text not null, status text not null default 'active', auth_user_id uuid
);
create table public.items (
    id uuid primary key, ref_code text, title text, category text, status text,
    holding_office_id text references public.offices(id),
    is_cash boolean default false, cash_amount numeric(10, 2),
    releasing_office_id text references public.offices(id),
    claimant_name text, claimant_id_ref text, release_notes text, released_at timestamptz,
    finder_payout_name text, finder_payout_id_type text, finder_payout_id_last4 text,
    finder_payout_receipt_no text, finder_payout_amount numeric(10, 2),
    finder_payout_by text references public.offices(id), finder_payout_at timestamptz,
    pending_payout_cancelled_at timestamptz,
    pending_payout_cancelled_by text references public.offices(id),
    pending_payout_cancel_reason text,
    one_tenth_reward_amount numeric(10, 2), one_tenth_reward_receipt_no text
);

\ir ../migrations/20261129180000_us34_item_custody_record.sql

insert into public.offices values
    ('UB_SECURITY', 'University of Baguio Security Office', 'active', '00000000-0000-0000-0000-00000000000a'),
    ('UB_LIBRARY', 'University of Baguio Library', 'active', '00000000-0000-0000-0000-00000000000b'),
    ('UB_SUSPENDED', 'Suspended Desk', 'suspended', '00000000-0000-0000-0000-00000000000c');

insert into public.items (id, ref_code, title, category, status, holding_office_id, is_cash, cash_amount,
    finder_payout_name, finder_payout_id_type, finder_payout_id_last4, finder_payout_receipt_no,
    finder_payout_amount, finder_payout_by, finder_payout_at) values
    ('55555555-5555-5555-5555-555555555501', 'BS-0101', 'Brown envelope', 'Cash', 'paid_to_finder', 'UB_SECURITY',
     true, 5000, 'Ana Reyes', 'UMID', '4921', 'OR-7781', 5000, 'UB_SECURITY', '2026-11-29T06:05:00Z');
insert into public.items (id, ref_code, title, category, status, holding_office_id, is_cash, cash_amount,
    releasing_office_id, claimant_name, claimant_id_ref, released_at,
    pending_payout_cancelled_at, pending_payout_cancelled_by, pending_payout_cancel_reason,
    one_tenth_reward_amount, one_tenth_reward_receipt_no) values
    ('55555555-5555-5555-5555-555555555502', 'BS-0102', 'Wallet with cash', 'Cash', 'released', 'UB_SECURITY',
     true, 3000, 'UB_SECURITY', 'Jose Santos', 'Driver''s licence N01-23-456789', '2026-11-28T02:00:00Z',
     '2026-11-28T02:00:00Z', 'UB_SECURITY', 'Owner claimed after the reward date', 300, 'OR-7790');
insert into public.items (id, ref_code, title, category, status, holding_office_id) values
    ('55555555-5555-5555-5555-555555555503', 'BS-0103', 'Blue umbrella', 'General', 'held', 'UB_SECURITY'),
    ('55555555-5555-5555-5555-555555555504', 'BS-0104', 'Old phone', 'General', 'disposed', 'UB_SECURITY'),
    ('55555555-5555-5555-5555-555555555505', 'BS-0105', 'Red jacket', 'General', 'transferred', 'UB_SECURITY');

create function pg_temp.as_user(p_sub text) returns void language sql as $$
    select set_config('request.jwt.claim.sub', coalesce(p_sub, ''), true)
$$;

create function pg_temp.sqlstate_of(p_id uuid) returns text language plpgsql as $$
begin
    perform * from public.get_item_custody_record(p_id);
    return 'ok';
exception when others then
    return sqlstate;
end $$;

do $$
declare
    r record;
    v_count int;
begin
    -- 1. The holding office reads the full payout receipt.
    perform pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
    select * into r from public.get_item_custody_record('55555555-5555-5555-5555-555555555501');
    if r.status <> 'paid_to_finder' or r.finder_payout_name <> 'Ana Reyes'
       or r.finder_payout_id_type <> 'UMID' or r.finder_payout_id_last4 <> '4921'
       or r.finder_payout_receipt_no <> 'OR-7781' or r.finder_payout_amount <> 5000
       or r.finder_payout_office_name <> 'University of Baguio Security Office'
       or r.finder_payout_at <> '2026-11-29T06:05:00Z'::timestamptz then
        raise exception 'payout receipt wrong: %', row_to_json(r);
    end if;

    -- 2. The released owner claim carries the Art. 720 record, with the
    -- claimant ID cut to its last four characters.
    select * into r from public.get_item_custody_record('55555555-5555-5555-5555-555555555502');
    if r.status <> 'released' or r.claimant_name <> 'Jose Santos' or r.claimant_id_last4 <> '6789'
       or r.releasing_office_name <> 'University of Baguio Security Office'
       or r.pending_payout_cancel_reason <> 'Owner claimed after the reward date'
       or r.pending_payout_cancelled_office_name <> 'University of Baguio Security Office'
       or r.one_tenth_reward_amount <> 300 or r.one_tenth_reward_receipt_no <> 'OR-7790' then
        raise exception 'owner-claim record wrong: %', row_to_json(r);
    end if;
    if row_to_json(r)::text like '%N01-23%' then
        raise exception 'the full claimant ID reference leaked';
    end if;

    -- 3. Live and other terminal items, and unknown ids, return no row.
    select count(*) into v_count from public.get_item_custody_record('55555555-5555-5555-5555-555555555503');
    if v_count <> 0 then raise exception 'a held item returned a custody record'; end if;
    select count(*) into v_count from public.get_item_custody_record('55555555-5555-5555-5555-555555555504');
    if v_count <> 0 then raise exception 'a disposed item returned a custody record'; end if;
    select count(*) into v_count from public.get_item_custody_record('55555555-5555-5555-5555-555555555505');
    if v_count <> 0 then raise exception 'a transferred item returned a custody record'; end if;
    select count(*) into v_count from public.get_item_custody_record('55555555-5555-5555-5555-5555555555ff');
    if v_count <> 0 then raise exception 'an unknown id returned a row'; end if;

    -- 4. Another office, a suspended office, the central admin (no office
    -- row) and a signed-out caller all get 42501.
    perform pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
    if pg_temp.sqlstate_of('55555555-5555-5555-5555-555555555501') <> '42501' then
        raise exception 'another office was not refused';
    end if;
    perform pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
    if pg_temp.sqlstate_of('55555555-5555-5555-5555-555555555501') <> '42501' then
        raise exception 'a suspended office was not refused';
    end if;
    perform pg_temp.as_user('00000000-0000-0000-0000-0000000000ad');
    if pg_temp.sqlstate_of('55555555-5555-5555-5555-555555555501') <> '42501' then
        raise exception 'a caller without an office was not refused';
    end if;
    perform pg_temp.as_user(null);
    if pg_temp.sqlstate_of('55555555-5555-5555-5555-555555555501') <> '42501' then
        raise exception 'a signed-out caller was not refused';
    end if;

    -- 5. Only signed-in roles may call it at all.
    if has_function_privilege('anon', 'public.get_item_custody_record(uuid)', 'execute') then
        raise exception 'anon can execute get_item_custody_record';
    end if;
    if not has_function_privilege('authenticated', 'public.get_item_custody_record(uuid)', 'execute') then
        raise exception 'authenticated cannot execute get_item_custody_record';
    end if;
end $$;

\echo 'item_custody_record: all checks passed'
