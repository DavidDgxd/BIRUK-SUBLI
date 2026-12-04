-- Issue #163: real-Postgres checks that an office reads only the items it
-- holds and writes none directly. The superuser bypasses RLS, so every check
-- runs as the `authenticated` role, the way PostgREST runs a signed-in request.
-- Run: psql -h localhost -p 5433 -U postgres -v ON_ERROR_STOP=1 -f supabase/tests/items_rls_scope.sql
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
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;

create table public.offices (
    id text primary key, name text not null, status text not null default 'active', auth_user_id uuid
);
alter table public.offices enable row level security;
create policy "Offices are viewable by everyone" on public.offices for select using (true);
grant select on public.offices to authenticated;

create table public.items (
    id uuid primary key, ref_code text, title text, status text not null,
    holding_office_id text not null references public.offices(id),
    description text, storage_location text, claimant_name text, finder_payout_name text,
    is_cash boolean not null default false, cash_amount numeric(10, 2), reward_date date,
    finder_name text, finder_contact text
);
alter table public.items enable row level security;

-- The state this migration replaces, including Supabase's default grant of
-- every privilege on a new public table to authenticated.
create policy "Staff have full access to items" on public.items for all to authenticated using (true);
grant all on table public.items to authenticated;

insert into public.offices values
    ('UB_SECURITY', 'Security Office', 'active', '00000000-0000-0000-0000-00000000000a'),
    ('UB_LIBRARY', 'Library', 'active', '00000000-0000-0000-0000-00000000000b'),
    ('UB_SUSPENDED', 'Suspended Desk', 'suspended', '00000000-0000-0000-0000-00000000000c');
insert into public.items (id, ref_code, title, status, holding_office_id, description, storage_location,
    claimant_name, finder_payout_name, is_cash, cash_amount, reward_date, finder_name) values
    ('66666666-6666-6666-6666-666666666601', 'BS-A1', 'Envelope', 'held', 'UB_SECURITY', 'red seal', 'Safe 1',
     null, null, true, 500, current_date + 3, 'Ana Reyes'),
    ('66666666-6666-6666-6666-666666666602', 'BS-A2', 'Wallet', 'paid_to_finder', 'UB_SECURITY', 'brown', 'Safe 2',
     null, 'Ana Reyes', true, 900, current_date - 1, 'Ana Reyes'),
    ('66666666-6666-6666-6666-666666666603', 'BS-B1', 'Phone', 'released', 'UB_LIBRARY', 'cracked', 'Shelf 4',
     'Jose Santos', null, false, null, null, null),
    ('66666666-6666-6666-6666-666666666604', 'BS-B2', 'Cash bundle', 'held', 'UB_LIBRARY', 'rubber band', 'Drawer',
     null, null, true, 1200, current_date + 1, 'Pedro Cruz'),
    ('66666666-6666-6666-6666-666666666605', 'BS-S1', 'Umbrella', 'held', 'UB_SUSPENDED', 'blue', 'Rack',
     null, null, false, null, null, null);

\ir ../migrations/20261127180000_us28_cash_reminders.sql

-- The hole, before the fix: the Library reads and edits a Security Office row.
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
do $$
declare v_count int;
begin
    select count(*) into v_count from public.items where holding_office_id = 'UB_SECURITY';
    if v_count <> 2 then raise exception 'expected the old policy to expose 2 rows, got %', v_count; end if;
    update public.items set storage_location = storage_location where ref_code = 'BS-A1';
    get diagnostics v_count = row_count;
    if v_count <> 1 then raise exception 'expected the old policy to allow the edit'; end if;
end $$;
reset role;

\ir ../migrations/20261129190000_scope_items_rls_to_holding_office.sql

-- An RPC-style SECURITY DEFINER reader, owned by the superuser, as the real
-- search and report RPCs are.
create function public.count_all_items() returns bigint language sql stable security definer
set search_path = public, pg_temp as $$ select count(*) from public.items $$;
grant execute on function public.count_all_items() to authenticated;

set role authenticated;

-- 1. The Security Office reads only its own items, closed ones included.
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$
declare v_refs text[];
begin
    select array_agg(ref_code order by ref_code) into v_refs from public.items;
    if v_refs is distinct from array['BS-A1', 'BS-A2'] then
        raise exception 'Security Office sees %', v_refs;
    end if;
    -- The cash reminders view still returns its own due cash, and only that.
    select array_agg(ref_code order by ref_code) into v_refs from public.staff_reminders_view;
    if v_refs is distinct from array['BS-A1'] then
        raise exception 'reminders view returned %', v_refs;
    end if;
    -- SECURITY DEFINER RPCs still see every row.
    if public.count_all_items() <> 5 then raise exception 'a definer RPC lost rows'; end if;
    -- #205: the holding office reads its own private verification notes,
    -- on a held item and on a closed one.
    if (select description from public.items where ref_code = 'BS-A1') is distinct from 'red seal'
       or (select description from public.items where ref_code = 'BS-A2') is distinct from 'brown' then
        raise exception 'the Security Office cannot read its own private notes';
    end if;
end $$;

-- 2. Writes are refused outright, even on the office's own row.
do $$
declare
    v_case text;
    v_state text;
begin
    foreach v_case in array array[
        'update public.items set storage_location = ''moved'' where ref_code = ''BS-A1''',
        'delete from public.items where ref_code = ''BS-A1''',
        'insert into public.items (id, ref_code, title, status, holding_office_id) values (gen_random_uuid(), ''X'', ''X'', ''held'', ''UB_SECURITY'')'
    ] loop
        v_state := null;
        begin
            execute v_case;
        exception when others then
            v_state := sqlstate;
        end;
        if v_state is distinct from '42501' then
            raise exception 'expected 42501, got % for: %', coalesce(v_state, 'success'), v_case;
        end if;
    end loop;
end $$;

-- 3. The Library reads only its own rows; the Security Office's are invisible.
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
do $$
declare v_refs text[];
begin
    select array_agg(ref_code order by ref_code) into v_refs from public.items;
    if v_refs is distinct from array['BS-B1', 'BS-B2'] then
        raise exception 'Library sees %', v_refs;
    end if;
    if exists (select 1 from public.items where finder_payout_name is not null) then
        raise exception 'the Library can read another office''s payout record';
    end if;
    -- #205: another office's private notes stay hidden, even by id.
    if exists (select 1 from public.items
                where id = '66666666-6666-6666-6666-666666666601' and description is not null) then
        raise exception 'the Library can read another office''s private notes';
    end if;
end $$;

-- 4. A suspended office, the central admin (no office row) and a session
-- with no user read nothing directly.
do $$
declare
    v_sub text;
    v_count int;
begin
    foreach v_sub in array array[
        '00000000-0000-0000-0000-00000000000c',
        '00000000-0000-0000-0000-0000000000ad',
        ''
    ] loop
        perform set_config('request.jwt.claim.sub', v_sub, false);
        select count(*) into v_count from public.items;
        if v_count <> 0 then
            raise exception 'session % read % rows', coalesce(nullif(v_sub, ''), 'without a user'), v_count;
        end if;
    end loop;
end $$;

-- 5. An item transferred away stops being readable by its old office.
reset role;
update public.items set holding_office_id = 'UB_LIBRARY' where ref_code = 'BS-A1';
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$
begin
    if exists (select 1 from public.items where ref_code = 'BS-A1') then
        raise exception 'the old office still reads a transferred item';
    end if;
end $$;
reset role;

-- 6. anon still has no access at all.
do $$
begin
    if has_table_privilege('anon', 'public.items', 'select') then
        raise exception 'anon can select items';
    end if;
    if has_table_privilege('authenticated', 'public.items', 'update')
       or has_table_privilege('authenticated', 'public.items', 'insert')
       or has_table_privilege('authenticated', 'public.items', 'delete') then
        raise exception 'authenticated kept a write privilege on items';
    end if;
end $$;

\echo 'items_rls_scope: all checks passed'
