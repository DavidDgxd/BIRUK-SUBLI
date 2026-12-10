-- #168: internal helpers are not executable by client roles, while
-- client-callable RPCs keep their grants.
-- Run in a fresh database (the masking suite already defines public.match_items):
--   createdb -h localhost -p 5433 -U postgres internal_helper_privileges
--   psql -h localhost -p 5433 -U postgres -d internal_helper_privileges \
--     -v ON_ERROR_STOP=1 -f supabase/tests/internal_helper_privileges.sql
\set ON_ERROR_STOP on

create extension if not exists vector;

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

-- Supabase's pg_default_acl grants EXECUTE on new public functions directly to
-- these roles. Reproduce it here so this test fails if the migration ever stops
-- revoking FROM the client roles (a `from public`-only revoke would not fix it).
alter default privileges in schema public
    grant execute on functions to anon, authenticated, service_role;

-- Minimal stand-ins with the exact signatures the migration revokes.
create or replace function public.touch_search_synonyms() returns trigger
language plpgsql as $$ begin return new; end $$;
create or replace function public.normalize_search_synonyms() returns trigger
language plpgsql as $$ begin return new; end $$;
create or replace function public.calculate_cash_reward_date() returns trigger
language plpgsql as $$ begin return new; end $$;
create or replace function public.cosine_similarity_or_null(
    p_left vector, p_right vector
) returns float language sql as $$ select 0::float $$;
create or replace function public.reject_zero_norm_embeddings() returns trigger
language plpgsql as $$ begin return new; end $$;
create or replace function public.mask_public_kind(
    p_category text, p_is_cash boolean
) returns text language sql as $$ select null::text $$;
create or replace function public.mask_public_title(
    p_title text, p_category text, p_is_cash boolean
) returns text language sql as $$ select null::text $$;
create or replace function public.mask_public_image_url(
    p_image_url text, p_category text, p_is_cash boolean
) returns text language sql as $$ select null::text $$;
create or replace function public.mask_public_search_text(
    p_search_text text, p_category text, p_is_cash boolean
) returns text language sql as $$ select null::text $$;
create or replace function public.mask_public_similarity(
    p_similarity float, p_category text, p_is_cash boolean
) returns float language sql as $$ select 0::float $$;
create or replace function public.mask_public_image_similarity(
    p_similarity float, p_category text, p_is_cash boolean
) returns float language sql as $$ select 0::float $$;
create or replace function public.search_tokens(q text) returns text[]
language sql as $$ select '{}'::text[] $$;
create or replace function public.is_valid_contact(p_contact text) returns boolean
language sql as $$ select true $$;
create or replace function public.prune_login_history_retention()
returns trigger language plpgsql as $$ begin return null; end $$;

-- Stand-ins for client-callable RPCs that must keep their grants.
create or replace function public.match_items(
    query_embedding vector(512), match_threshold float default 0.55,
    match_count int default 15, filter_office text default null,
    date_from date default null, date_to date default null,
    query_text text default null
) returns table (id uuid, similarity float)
language sql as $$ select null::uuid, 0::float where false $$;
create or replace function public.get_item_public(item_id_input uuid)
returns table (id uuid)
language sql as $$ select null::uuid where false $$;

grant execute on function public.match_items(
    vector, double precision, integer, text, date, date, text
) to anon, authenticated, service_role;
grant execute on function public.get_item_public(uuid)
    to anon, authenticated, service_role;

\ir ../migrations/20261129200000_revoke_internal_helper_execute.sql

-- is_valid_contact's revoke ships in the #231 contact migration, which
-- cannot run against these stand-ins (it re-creates the save RPCs); apply
-- its revoke to the stand-in directly.
revoke all on function public.is_valid_contact(text)
    from public, anon, authenticated, service_role;

revoke all on function public.prune_login_history_retention()
    from public, anon, authenticated, service_role;

do $$
declare
    v_helper text;
    v_role text;
    v_helpers text[] := array[
        'public.touch_search_synonyms()',
        'public.normalize_search_synonyms()',
        'public.calculate_cash_reward_date()',
        'public.cosine_similarity_or_null(vector, vector)',
        'public.reject_zero_norm_embeddings()',
        'public.mask_public_kind(text, boolean)',
        'public.mask_public_title(text, text, boolean)',
        'public.mask_public_image_url(text, text, boolean)',
        'public.mask_public_search_text(text, text, boolean)',
        'public.mask_public_similarity(float, text, boolean)',
        'public.mask_public_image_similarity(float, text, boolean)',
        'public.search_tokens(text)',
        'public.is_valid_contact(text)',
        'public.prune_login_history_retention()'
    ];
begin
    foreach v_helper in array v_helpers loop
        foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
            if has_function_privilege(v_role::name, v_helper, 'execute') then
                raise exception 'role % can execute internal helper %', v_role, v_helper;
            end if;
        end loop;
        if not has_function_privilege('postgres', v_helper, 'execute') then
            raise exception 'owner lost EXECUTE on helper %', v_helper;
        end if;
    end loop;

    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
        if not has_function_privilege(
            v_role::name,
            'public.match_items(vector, double precision, integer, text, date, date, text)',
            'execute'
        ) then
            raise exception 'role % lost EXECUTE on match_items', v_role;
        end if;
        if not has_function_privilege(
            v_role::name, 'public.get_item_public(uuid)', 'execute'
        ) then
            raise exception 'role % lost EXECUTE on get_item_public', v_role;
        end if;
    end loop;
end $$;

-- Restore the container's default ACL for any later script in this database.
alter default privileges in schema public
    revoke execute on functions from anon, authenticated, service_role;

\echo 'internal_helper_privileges: all checks passed'
