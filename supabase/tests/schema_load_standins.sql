-- Minimal stand-ins for a fresh local Supabase database, used by CI to load
-- ai-service/supabase/schema.sql once with ON_ERROR_STOP=1. Supabase creates
-- the auth and storage schemas, their tables, and the anon / authenticated /
-- service_role roles before any migration runs, so schema.sql may assume they
-- exist. The pgvector service is plain PostgreSQL, hence the small bootstrap.
-- Run: psql -h localhost -p 5433 -U postgres -d schema_load -v ON_ERROR_STOP=1 -f supabase/tests/schema_load_standins.sql
\set ON_ERROR_STOP on

do $$
begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then
        execute 'create role anon nologin';
    end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then
        execute 'create role authenticated nologin';
    end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then
        execute 'create role service_role nologin';
    end if;
end $$;

-- Supabase Auth stand-in. The claims PostgREST sets drive auth.uid() and
-- auth.jwt(); schema.sql reads auth.users for office login addresses.
create schema if not exists auth;

create table if not exists auth.users (
    id uuid primary key,
    email text
);

create or replace function auth.uid() returns uuid
language sql stable
as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

create or replace function auth.jwt() returns jsonb
language sql stable
as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;

-- Supabase Storage stand-in. schema.sql seeds the public item-photos bucket and
-- scopes its policies to that bucket on storage.objects.
create schema if not exists storage;

create table if not exists storage.buckets (
    id text primary key,
    name text not null,
    public boolean not null default false,
    file_size_limit bigint,
    allowed_mime_types text[]
);

create table if not exists storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text not null references storage.buckets(id),
    name text,
    owner uuid,
    created_at timestamptz not null default now()
);

alter table storage.objects enable row level security;
