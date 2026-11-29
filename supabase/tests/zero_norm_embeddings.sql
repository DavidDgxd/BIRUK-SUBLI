-- Issue #152: real-Postgres checks that zero-norm embeddings cannot be stored
-- or ranked. Runs the masking migrations, seeds degenerate rows under the old
-- definitions, proves they NaN-pass the floors, then applies the fix.
-- Run: psql -h localhost -p 5433 -U postgres -v ON_ERROR_STOP=1 -f supabase/tests/zero_norm_embeddings.sql
\set ON_ERROR_STOP on

create extension if not exists vector;

-- Same pg_trgm fallback as match_items_masking.sql for WASM Postgres builds.
do $$
begin
    if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname = 'public' and p.proname = 'similarity') then
        begin
            execute 'create extension if not exists pg_trgm';
        exception when others then
            execute 'create function public.similarity(text, text) returns real language sql immutable as ' || quote_literal('select 0::real');
        end;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'anon') then execute 'create role anon nologin'; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'create role authenticated nologin'; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then execute 'create role service_role nologin'; end if;
end $$;

create table public.offices (id text primary key, name text not null, counter_hours text, address text);
create table public.items (
    id uuid primary key, ref_code text, title text, category text, status text, image_url text,
    holding_office_id text references public.offices(id), date_received date, created_at timestamptz,
    is_cash boolean not null default false, embedding vector(512), text_embedding vector(384),
    image_embedding vector(512), search_text text
);
create table public.lost_reports (id uuid primary key, status text not null default 'open', embedding vector(512) not null);
create table public.found_reports (id uuid primary key, status text not null default 'pending', embedding vector(512));
create or replace function public.search_tokens (q text) returns text[]
language sql immutable set search_path = public, pg_temp as $$
    select coalesce(array_agg(distinct token), '{}'::text[])
    from unnest(regexp_split_to_array(lower(coalesce(q, '')), '[^[:alnum:]]+')) as token
    where length(token) >= 3;
$$;

\ir ../migrations/20261121120000_match_items_redact_cash_documents.sql
\ir ../migrations/20261123120000_mask_lexical_search_text.sql
\ir ../migrations/20261124120000_mask_vector_search_scores.sql

create function pg_temp.vec(a float, b float default 0) returns vector(512)
language sql as $$ select ('[' || a || ',' || b || ',' || repeat('0,', 509) || '0]')::vector(512) $$;
create function pg_temp.vec384(a float, b float default 0) returns vector(384)
language sql as $$ select ('[' || a || ',' || b || ',' || repeat('0,', 381) || '0]')::vector(384) $$;

insert into public.offices values ('office-1', 'Central Office', 'Mon-Fri 8-5', 'University of Baguio Main Lobby');
insert into public.items (id, ref_code, title, category, status, image_url, holding_office_id, date_received, created_at, is_cash, embedding, text_embedding, image_embedding, search_text) values
    ('22222222-2222-2222-2222-222222222201', 'REF-HEALTHY', 'Blue umbrella', 'General', 'held', 'u.jpg', 'office-1', current_date - 1, now(), false,
        pg_temp.vec(1, 0), pg_temp.vec384(1, 0), pg_temp.vec(1, 0), lower('Blue umbrella General')),
    -- A probe row written straight to the database: every vector all zero.
    ('22222222-2222-2222-2222-222222222202', 'REF-ZERO', 'Probe row', 'General', 'held', 'p.jpg', 'office-1', current_date - 2, now(), false,
        pg_temp.vec(0, 0), pg_temp.vec384(0, 0), pg_temp.vec(0, 0), lower('Probe row General')),
    -- A masked cash row with a zero vector: it must keep matching on keywords.
    ('22222222-2222-2222-2222-222222222203', 'REF-CASH-ZERO', 'Brown envelope', 'Cash', 'held', 'c.jpg', 'office-1', current_date - 3, now(), true,
        pg_temp.vec(0, 0), pg_temp.vec384(0, 0), null, lower('Brown envelope Cash'));
insert into public.lost_reports (id, embedding) values ('33333333-3333-3333-3333-333333333301', pg_temp.vec(0, 0));
insert into public.found_reports (id, embedding) values ('44444444-4444-4444-4444-444444444401', pg_temp.vec(0, 0));

-- The bug, before the fix: the all-zero row passes the 0.55 floor as NaN and
-- ranks first for an unrelated query vector.
do $$
declare v_first text;
begin
    select ref_code into v_first
      from public.match_items(pg_temp.vec(0, 1), 0.55, 10) limit 1;
    if v_first is distinct from 'REF-ZERO' then
        raise exception 'expected the unfixed match_items to rank REF-ZERO first, got %', v_first;
    end if;
end $$;

\ir ../migrations/20261129160000_reject_zero_norm_embeddings.sql

do $$
declare
    v_count int;
    v_ids text[];
begin
    -- Cleanup: degenerate item and found-report vectors are now null.
    select count(*) into v_count from public.items
     where ref_code in ('REF-ZERO', 'REF-CASH-ZERO')
       and (embedding is not null or text_embedding is not null or image_embedding is not null);
    if v_count <> 0 then raise exception 'zero item vectors were not cleared'; end if;
    if exists (select 1 from public.found_reports where embedding is not null) then
        raise exception 'zero found-report vector was not cleared';
    end if;
    if not exists (select 1 from public.items where ref_code = 'REF-HEALTHY' and embedding is not null
                   and text_embedding is not null and image_embedding is not null) then
        raise exception 'a healthy item lost its vectors';
    end if;
end $$;

-- Put the zero vectors back behind the trigger's back, so the read-time
-- guards are tested against a stored degenerate row, not a cleaned one.
alter table public.items disable trigger items_reject_zero_norm_embeddings;
update public.items
   set embedding = pg_temp.vec(0, 0), text_embedding = pg_temp.vec384(0, 0), image_embedding = pg_temp.vec(0, 0)
 where ref_code = 'REF-ZERO';
update public.items
   set embedding = pg_temp.vec(0, 0), text_embedding = pg_temp.vec384(0, 0)
 where ref_code = 'REF-CASH-ZERO';
alter table public.items enable trigger items_reject_zero_norm_embeddings;

do $$
declare
    v_count int;
    v_ids text[];
begin
    -- Read time: a healthy query never surfaces the probe row.
    select array_agg(ref_code order by ref_code) into v_ids
      from public.match_items(pg_temp.vec(1, 0), 0.55, 10);
    if v_ids is distinct from array['REF-HEALTHY'] then
        raise exception 'match_items returned %', v_ids;
    end if;
    select array_agg(ref_code order by ref_code) into v_ids
      from public.match_items_hybrid(pg_temp.vec(1, 0), 0.55, 10, null, null, null, 'umbrella');
    if v_ids is distinct from array['REF-HEALTHY'] then
        raise exception 'match_items_hybrid returned %', v_ids;
    end if;
    select array_agg(ref_code order by ref_code) into v_ids
      from public.match_items_two_tower(pg_temp.vec384(1, 0), pg_temp.vec(1, 0), 0.30, 10);
    if v_ids is distinct from array['REF-HEALTHY'] then
        raise exception 'match_items_two_tower returned %', v_ids;
    end if;

    -- Read time: a degenerate query ranks nothing on vectors alone.
    select count(*) into v_count from public.match_items(pg_temp.vec(0, 0), 0.55, 10);
    if v_count <> 0 then raise exception 'a zero query returned % rows from match_items', v_count; end if;
    select count(*) into v_count
      from public.match_items_hybrid(pg_temp.vec(0, 0), 0.55, 10, null, null, null, null);
    if v_count <> 0 then raise exception 'a zero query returned % rows from match_items_hybrid', v_count; end if;
    select count(*) into v_count
      from public.match_items_two_tower(pg_temp.vec384(0, 0), pg_temp.vec(0, 0), 0.0, 10);
    if v_count <> 0 then raise exception 'a zero query returned % rows from match_items_two_tower', v_count; end if;

    -- Masking is unchanged: the cash row still matches its keyword at 0.55.
    select array_agg(ref_code) into v_ids
      from public.match_items_hybrid(pg_temp.vec(1, 0), 0.55, 10, null, null, null, 'cash')
     where similarity = 0.55;
    if v_ids is distinct from array['REF-CASH-ZERO'] then
        raise exception 'masked cash keyword match changed: %', v_ids;
    end if;
end $$;

-- Write time: every table refuses a zero vector with 22023.
do $$
declare
    v_state text;
    v_case text;
begin
    foreach v_case in array array[
        'insert into public.items (id, ref_code, status, holding_office_id, embedding) values (gen_random_uuid(), ''X1'', ''held'', ''office-1'', pg_temp.vec(0, 0))',
        'insert into public.items (id, ref_code, status, holding_office_id, text_embedding) values (gen_random_uuid(), ''X2'', ''held'', ''office-1'', pg_temp.vec384(0, 0))',
        'insert into public.items (id, ref_code, status, holding_office_id, image_embedding) values (gen_random_uuid(), ''X3'', ''held'', ''office-1'', pg_temp.vec(0, 0))',
        'update public.items set embedding = pg_temp.vec(0, 0) where ref_code = ''REF-HEALTHY''',
        'insert into public.lost_reports (id, embedding) values (gen_random_uuid(), pg_temp.vec(0, 0))',
        'insert into public.found_reports (id, embedding) values (gen_random_uuid(), pg_temp.vec(0, 0))'
    ] loop
        v_state := null;
        begin
            execute v_case;
        exception when others then
            v_state := sqlstate;
        end;
        if v_state is distinct from '22023' then
            raise exception 'expected 22023, got % for: %', coalesce(v_state, 'success'), v_case;
        end if;
    end loop;

    -- Healthy and null vectors still write.
    insert into public.items (id, ref_code, status, holding_office_id, embedding, text_embedding)
        values (gen_random_uuid(), 'OK1', 'held', 'office-1', pg_temp.vec(0.6, 0.8), null);
    insert into public.found_reports (id, embedding) values (gen_random_uuid(), null);

    -- A legacy zero lost report can still be closed: only vector writes are checked.
    update public.lost_reports set status = 'closed' where id = '33333333-3333-3333-3333-333333333301';
end $$;

\echo 'zero_norm_embeddings: all checks passed'
