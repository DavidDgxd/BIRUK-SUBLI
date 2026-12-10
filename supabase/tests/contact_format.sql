-- Issue #231: real-Postgres checks for the contact-format guard.
-- is_valid_contact accepts a valid email or PH mobile (spaces/dashes and
-- other whitespace ignored); the three save RPCs reject anything else with
-- 22023, while a blank contact stays allowed.
-- Run: psql -h localhost -p 5433 -U postgres -v ON_ERROR_STOP=1 -f supabase/tests/contact_format.sql
\set ON_ERROR_STOP on

create extension if not exists vector;

do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then execute 'create role anon nologin'; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'create role authenticated nologin'; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then execute 'create role service_role nologin'; end if;
end $$;

create sequence items_ref_seq start 100;
create sequence lost_reports_ref_seq start 100;
create sequence found_reports_ref_seq start 100;

create table public.offices (
    id text primary key, name text not null, status text not null default 'active',
    auth_user_id uuid
);
create table public.items (
    id uuid primary key default gen_random_uuid(),
    ref_code text unique not null default ('BS-' || lpad(nextval('items_ref_seq')::text, 4, '0')),
    title text not null, description text not null, category text not null default 'General',
    status text not null default 'held', image_url text,
    date_received date not null default current_date,
    holding_office_id text not null, logging_office_id text not null,
    storage_location text, embedding vector(512), text_embedding vector(384),
    image_embedding vector(512), is_cash boolean default false not null,
    cash_amount numeric(10, 2) default 0.00, finder_name text, finder_contact text,
    ai_caption text
);
create table public.lost_reports (
    id uuid primary key default gen_random_uuid(),
    ref_code text unique not null default ('LR-' || lpad(nextval('lost_reports_ref_seq')::text, 4, '0')),
    description text not null, area_route text not null, date_lost date not null,
    contact_info text, image_url text, embedding vector(512),
    text_embedding vector(384), image_embedding vector(512),
    status text not null default 'open', created_at timestamptz default now()
);
create table public.found_reports (
    id uuid primary key default gen_random_uuid(),
    ref_code text unique not null default ('FR-' || lpad(nextval('found_reports_ref_seq')::text, 4, '0')),
    short_note text not null, found_location text not null, found_date date not null,
    image_url text not null, finder_contact text, embedding vector(512),
    status text not null default 'pending', created_at timestamptz default now()
);

\ir ../migrations/20261210120000_issue231_contact_format.sql

insert into public.offices (id, name, status, auth_user_id)
values ('UB_SECURITY', 'University of Baguio Security Office', 'active', null);

create function pg_temp.vec512() returns vector(512) language sql immutable as $$
    select array_fill(0.0::double precision, ARRAY[512])::vector(512)
$$;

create function pg_temp.lost_state(p_contact text) returns text language plpgsql as $$
begin
    perform * from public.submit_lost_report(
        'Black umbrella', 'Session Road', current_date, p_contact, null, pg_temp.vec512());
    return 'ok';
exception when others then
    return sqlstate;
end $$;

create function pg_temp.found_state(p_contact text) returns text language plpgsql as $$
begin
    perform public.submit_found_report(
        'Black wallet', 'Session Road', current_date,
        'https://example.test/wallet.webp', p_contact, null);
    return 'ok';
exception when others then
    return sqlstate;
end $$;

create function pg_temp.custody_state(p_contact text) returns text language plpgsql as $$
begin
    perform * from public.submit_staff_custody(
        p_office_id => 'UB_SECURITY',
        p_title => 'Brown envelope',
        p_description => 'Brown envelope with a rubber band.',
        p_storage_location => 'Locker 1, Bin A',
        p_image_url => 'https://example.test/envelope.webp',
        p_category => 'General',
        p_embedding => pg_temp.vec512(),
        p_finder_contact => p_contact
    );
    return 'ok';
exception when others then
    return sqlstate;
end $$;

do $$
begin
    -- The helper itself: emails and PH mobiles, whitespace ignored.
    if not public.is_valid_contact('juan.delacruz@example.com') then raise exception 'valid email rejected'; end if;
    if not public.is_valid_contact('0917 555 1234') then raise exception 'spaced mobile rejected'; end if;
    if not public.is_valid_contact('+63 917-555-1234') then raise exception 'dashed +63 mobile rejected'; end if;
    if not public.is_valid_contact(E'0917\t555\t1234') then raise exception 'tab-separated mobile rejected'; end if;
    if public.is_valid_contact('67') then raise exception 'short value accepted'; end if;
    if public.is_valid_contact('hello world') then raise exception 'words accepted'; end if;
    if public.is_valid_contact('') then raise exception 'empty accepted as valid'; end if;
    if public.is_valid_contact(null) then raise exception 'null accepted as valid'; end if;

    -- Lost reports: bad rejected, good and blank pass.
    if pg_temp.lost_state('hello world') <> '22023' then raise exception 'lost report accepted a bad contact'; end if;
    if pg_temp.lost_state('juan@example.com') <> 'ok' then raise exception 'lost report rejected a valid email'; end if;
    if pg_temp.lost_state('') <> 'ok' then raise exception 'lost report rejected a blank contact'; end if;

    -- Found reports: bad rejected, good passes.
    if pg_temp.found_state('67') <> '22023' then raise exception 'found report accepted a bad contact'; end if;
    if pg_temp.found_state('0917 555 1234') <> 'ok' then raise exception 'found report rejected a valid mobile'; end if;

    -- Staff custody: bad rejected at the database, good stored.
    if pg_temp.custody_state('hello world') <> '22023' then raise exception 'custody accepted a bad contact'; end if;
    if pg_temp.custody_state('0917 555 1234') <> 'ok' then raise exception 'custody rejected a valid mobile'; end if;
    if not exists (select 1 from public.items where finder_contact = '0917 555 1234') then
        raise exception 'valid custody contact was not stored';
    end if;
end $$;

\echo 'contact_format: all checks passed'
