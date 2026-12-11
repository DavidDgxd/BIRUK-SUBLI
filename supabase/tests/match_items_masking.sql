-- Issues #123 and #128: real-Postgres masking tests for every public item RPC.
-- Run: psql -h localhost -p 5433 -U postgres -v ON_ERROR_STOP=1 -f supabase/tests/match_items_masking.sql
\set ON_ERROR_STOP on

create extension if not exists vector;

-- pg_trgm supplies similarity() for the lexical half. WASM Postgres builds
-- without it get a zero-score stub; lexical ranking is not under test here.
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

-- Stand-in for Supabase Auth, on the handler_names.sql pattern: the claims
-- PostgREST sets drive auth.uid() (sub) and auth.jwt() (the whole token).
-- Created only when the database does not already provide them.
do $$
begin
    create schema if not exists auth;
    if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname = 'auth' and p.proname = 'uid') then
        execute $fn$create function auth.uid() returns uuid language sql stable as
            'select (nullif(current_setting(''request.jwt.claims'', true), '''')::jsonb ->> ''sub'')::uuid'$fn$;
    end if;
    if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname = 'auth' and p.proname = 'jwt') then
        execute $fn$create function auth.jwt() returns jsonb language sql stable as
            'select coalesce(nullif(current_setting(''request.jwt.claims'', true), '''')::jsonb, ''{}''::jsonb)'$fn$;
    end if;
end $$;

-- Switches the caller class for the statements that follow: p_sub feeds
-- auth.uid(), p_role feeds auth.jwt() -> 'app_metadata' ->> 'role'. A null
-- value means the claim is absent, i.e. the anonymous or non-admin caller.
create function pg_temp.as_user(p_sub text, p_role text default null) returns void language sql as $$
    select set_config('request.jwt.claims',
        jsonb_build_object('sub', nullif(p_sub, ''), 'app_metadata',
            case when p_role is null then '{}'::jsonb else jsonb_build_object('role', p_role) end)::text, false),
           set_config('request.jwt.claim.sub', coalesce(p_sub, ''), false)
$$;

-- Issue #256: the cash-page predicate matches offices by auth_user_id and a
-- status of 'active', so the harness offices carry those columns too.
create table public.offices (
    id text primary key, name text not null, counter_hours text, address text,
    auth_user_id uuid, status text
);
create table public.items (
    id uuid primary key, ref_code text, title text, category text, status text, image_url text,
    holding_office_id text references public.offices(id), date_received date,
    received_by_name text, created_at timestamptz,
    is_cash boolean not null default false, embedding vector(512), text_embedding vector(384),
    image_embedding vector(512), search_text text
);
create or replace function public.search_tokens (q text) returns text[]
language sql immutable set search_path = public, pg_temp as $$
    select coalesce(array_agg(distinct token), '{}'::text[])
    from unnest(regexp_split_to_array(lower(coalesce(q, '')), '[^[:alnum:]]+')) as token
    where length(token) >= 3;
$$;

\ir ../migrations/20261114120000_public_browse_items.sql
\ir ../migrations/20261121120000_match_items_redact_cash_documents.sql

create function pg_temp.vec(a float, b float default 0) returns vector(512)
language sql as $$ select ('[' || a || ',' || b || ',' || repeat('0,', 509) || '0]')::vector(512) $$;
create function pg_temp.vec384(a float, b float default 0) returns vector(384)
language sql as $$ select ('[' || a || ',' || b || ',' || repeat('0,', 381) || '0]')::vector(384) $$;

insert into public.offices (id, name, counter_hours, address, auth_user_id, status) values
    ('office-1', 'Central Office', 'Mon-Fri 8-5', 'University of Baguio Main Lobby', '00000000-0000-0000-0000-00000000000a', 'active'),
    ('office-2', 'Library Office', 'Mon-Fri 9-5', 'University of Baguio Library', '00000000-0000-0000-0000-00000000000b', 'active'),
    ('office-3', 'Dorm Office', 'Mon-Fri 9-5', 'University of Baguio Dormitories', '00000000-0000-0000-0000-00000000000c', 'inactive');
insert into public.items (id, ref_code, title, category, status, image_url, holding_office_id, date_received, created_at, is_cash, embedding, text_embedding, search_text) values
    ('11111111-1111-1111-1111-111111111101', 'REF-GENERAL', 'Blue umbrella', 'General', 'held', 'umbrella.jpg', 'office-1', current_date - 1, now(), false, pg_temp.vec(1, 0), pg_temp.vec384(1, 0), lower('Blue umbrella General')),
    ('11111111-1111-1111-1111-111111111102', 'REF-CASH-CATEGORY', 'Brown envelope', 'Cash', 'held', 'cash-cat.jpg', 'office-1', current_date - 2, now(), false, pg_temp.vec(0.9, 0.43589), pg_temp.vec384(0.9, 0.43589), lower('Brown envelope Cash five thousand pesos inside')),
    ('11111111-1111-1111-1111-111111111103', 'REF-CASH-FLAG', 'Wallet with cash', 'Other', 'held', 'cash-flag.jpg', 'office-1', current_date - 3, now(), true, pg_temp.vec(0.9, 0.43589), pg_temp.vec384(0.9, 0.43589), lower('Wallet with cash Other folded bills')),
    ('11111111-1111-1111-1111-111111111104', 'REF-DOC-NEW', 'Juan Dela Cruz ID', 'Documents / IDs', 'held', 'id-new.jpg', 'office-1', current_date - 4, now(), false, pg_temp.vec(0.9, 0.43589), pg_temp.vec384(0.9, 0.43589), lower('Juan Dela Cruz ID Documents / IDs issued in quezon')),
    ('11111111-1111-1111-1111-111111111105', 'REF-DOC-LEGACY', 'Maria Santos passport', 'Document/ID', 'held', 'id-legacy.jpg', 'office-1', current_date - 5, now(), false, pg_temp.vec(0.9, 0.43589), pg_temp.vec384(0.9, 0.43589), lower('Maria Santos passport Document/ID burgundy cover')),
    ('11111111-1111-1111-1111-111111111106', 'REF-RELEASED-DOC', 'Released ID', 'Documents / IDs', 'released', 'id-released.jpg', 'office-1', current_date - 6, now(), false, pg_temp.vec(1, 0), pg_temp.vec384(1, 0), lower('Released ID Documents / IDs')),
    ('11111111-1111-1111-1111-111111111107', 'REF-TRANSFERRED', 'Transferred wallet', 'General', 'transferred', 'wallet.jpg', 'office-1', current_date - 7, now(), false, pg_temp.vec(1, 0), pg_temp.vec384(1, 0), lower('Transferred wallet General')),
    ('11111111-1111-1111-1111-111111111108', 'REF-RESOLVED', 'Resolved bag', 'General', 'resolved', 'bag.jpg', 'office-1', current_date - 8, now(), false, pg_temp.vec(1, 0), pg_temp.vec384(1, 0), lower('Resolved bag General')),
    ('11111111-1111-1111-1111-111111111109', 'REF-DISPOSED', 'Disposed phone', 'General', 'disposed', 'phone.jpg', 'office-1', current_date - 9, now(), false, pg_temp.vec(1, 0), pg_temp.vec384(1, 0), lower('Disposed phone General')),
    ('11111111-1111-1111-1111-111111111110', 'REF-GENERAL-CAPTION', 'Phone case', 'Electronics', 'held', 'case.jpg', 'office-1', current_date - 13, now(), false, pg_temp.vec(0.8, 0.6), pg_temp.vec384(0.8, 0.6), lower('Phone case Electronics black case with a cracked corner'));

-- Issue #128: keyword-scored output of both search RPCs for a fixed set of
-- queries. Captured on the #124 definitions, then again after the #128 migration.
create function pg_temp.lexical_rows() returns table (label text, rpc text, id uuid, lexical_score float, score float, rank bigint)
language sql as $$
    with queries(label, text) as (values
        ('mixed', 'blue umbrella wallet document id'), ('umbrella', 'umbrella'),
        ('caption', 'cracked corner'), ('cash', 'cash'), ('documents', 'documents'),
        ('secret', 'juan dela cruz maria santos passport brown envelope wallet 5000'),
        ('hidden', 'santos 5000'), ('caption-hidden', 'thousand quezon folded burgundy'),
        ('unrelated', 'zebra'), ('empty', ''), ('photo-only', null))
    select q.label, 'match_items_hybrid', h.id, h.lexical_score, h.score,
           row_number() over (partition by q.label order by h.score desc, h.id)
    from queries q
    cross join lateral public.match_items_hybrid(pg_temp.vec(1, 0), 0.55, 50, null, null, null, q.text) h
    union all
    select q.label, 'match_items_two_tower', t.id, t.lexical_score, t.score,
           row_number() over (partition by q.label order by t.score desc, t.id)
    from queries q
    cross join lateral public.match_items_two_tower(pg_temp.vec384(1, 0), null, 0.0, 50, null, null, null, q.text) t
$$;

create temp table lexical_before as select * from pg_temp.lexical_rows();

\ir ../migrations/20261123120000_mask_lexical_search_text.sql
\ir ../migrations/20261124120000_mask_vector_search_scores.sql

create temp table results as
    select 'match_items' rpc, id, title, category, image_url from public.match_items(pg_temp.vec(1, 0), 0.55, 50, null, null, null, 'cash documents')
    union all select 'match_items_hybrid', id, title, category, image_url from public.match_items_hybrid(pg_temp.vec(1, 0), 0.55, 50, null, null, null, 'cash documents')
    union all select 'match_items_two_tower', id, title, category, image_url from public.match_items_two_tower(pg_temp.vec384(1, 0), null, 0.0, 50, null, null, null, 'cash documents')
    union all select 'list_public_items', id, title, category, image_url from public.list_public_items(50, 0, null, null, null);
    -- Issue #256: the get_item_public leg of this block moved below the
    -- migration load, where it runs as the anonymous caller and no longer
    -- expects the two cash rows.

create temp table expected (id uuid primary key, title text, category text, image_url text);
insert into expected values
    ('11111111-1111-1111-1111-111111111101', 'Blue umbrella', 'General', 'umbrella.jpg'),
    ('11111111-1111-1111-1111-111111111110', 'Phone case', 'Electronics', 'case.jpg'),
    ('11111111-1111-1111-1111-111111111102', 'Cash', 'Cash', null),
    ('11111111-1111-1111-1111-111111111103', 'Cash', 'Cash', null),
    ('11111111-1111-1111-1111-111111111104', 'Documents / IDs', 'Documents / IDs', null),
    ('11111111-1111-1111-1111-111111111105', 'Documents / IDs', 'Document/ID', null);

do $$
declare
    n int;
    t text;
begin
    select count(*) into n
    from (values ('match_items'), ('match_items_hybrid'), ('match_items_two_tower'),
                 ('list_public_items')) r(rpc)
    cross join expected e
    left join results x on x.rpc = r.rpc and x.id = e.id
    where x.id is null or x.title is distinct from e.title
       or x.category is distinct from e.category or x.image_url is distinct from e.image_url;
    if n > 0 then raise exception '% missing or wrongly masked expected rows', n; end if;

    select count(*) into n
    from (values ('match_items'), ('match_items_hybrid'), ('match_items_two_tower'),
                 ('list_public_items')) r(rpc)
    left join (select rpc, count(*) total from results group by rpc) c on c.rpc = r.rpc
    where c.total is distinct from 6;
    if n > 0 then raise exception '% RPCs returned the wrong row count', n; end if;

    select count(*) into n from results
    where id in ('11111111-1111-1111-1111-111111111106'::uuid, '11111111-1111-1111-1111-111111111107'::uuid,
                 '11111111-1111-1111-1111-111111111108'::uuid, '11111111-1111-1111-1111-111111111109'::uuid);
    if n > 0 then raise exception '% non-held rows leaked', n; end if;

    select title into t from public.match_items(pg_temp.vec(1, 0), 0.55, 50, null, null, null)
      order by similarity desc limit 1;
    if t is distinct from 'Blue umbrella' then raise exception 'ranking regressed: %', t; end if;
end $$;

-- Issue #128: keyword scores must not reveal masked text. Controls share each
-- masked row's public text and vectors but hide different text, so any score
-- gap between a masked row and its control would come from the hidden text.
insert into public.items (id, ref_code, title, category, status, image_url, holding_office_id, date_received, created_at, is_cash, embedding, text_embedding, search_text) values
    ('11111111-1111-1111-1111-111111111111', 'REF-CASH-CONTROL', 'Coin purse', 'Cash', 'held', 'purse.jpg', 'office-1', current_date - 10, now(), false, pg_temp.vec(0.9, 0.43589), pg_temp.vec384(0.9, 0.43589), lower('Coin purse Cash')),
    ('11111111-1111-1111-1111-111111111112', 'REF-DOC-CONTROL', 'Library card', 'Documents / IDs', 'held', 'card.jpg', 'office-1', current_date - 11, now(), false, pg_temp.vec(0.9, 0.43589), pg_temp.vec384(0.9, 0.43589), lower('Library card Documents / IDs')),
    ('11111111-1111-1111-1111-111111111113', 'REF-DOC-LEGACY-CONTROL', 'Bus pass', 'Document/ID', 'held', 'pass.jpg', 'office-1', current_date - 12, now(), false, pg_temp.vec(0.9, 0.43589), pg_temp.vec384(0.9, 0.43589), lower('Bus pass Document/ID'));

create temp table lexical as select * from pg_temp.lexical_rows();

-- Each masked row paired with the control that has the same public text.
create temp table masked_pairs (masked uuid, control uuid);
insert into masked_pairs values
    ('11111111-1111-1111-1111-111111111102', '11111111-1111-1111-1111-111111111111'),
    ('11111111-1111-1111-1111-111111111103', '11111111-1111-1111-1111-111111111111'),
    ('11111111-1111-1111-1111-111111111104', '11111111-1111-1111-1111-111111111112'),
    ('11111111-1111-1111-1111-111111111105', '11111111-1111-1111-1111-111111111113');

do $$
declare
    n int;
begin
    -- Hidden-only and unrelated queries no longer return masked rows at all:
    -- the neutral 0.55 passes the floor only behind a public lexical hit.
    select count(*) into n from lexical
    where label in ('secret', 'hidden', 'caption-hidden', 'unrelated')
      and id in (select masked from masked_pairs);
    if n > 0 then raise exception '% hidden or unrelated query surfaced a masked row', n; end if;

    select count(*) into n from lexical
    where label in ('secret', 'hidden', 'caption-hidden') and id in (select masked from masked_pairs) and lexical_score >= 1;
    if n > 0 then raise exception '% masked rows got a keyword hit on hidden text', n; end if;

    -- Public text still matches: masked rows on their masked title, unmasked
    -- rows on their title and caption.
    select count(*) into n from (values ('match_items_hybrid'), ('match_items_two_tower')) r(rpc)
    cross join (values ('cash', '11111111-1111-1111-1111-111111111102'::uuid),
                       ('cash', '11111111-1111-1111-1111-111111111103'::uuid),
                       ('documents', '11111111-1111-1111-1111-111111111104'::uuid),
                       ('documents', '11111111-1111-1111-1111-111111111105'::uuid),
                       ('umbrella', '11111111-1111-1111-1111-111111111101'::uuid),
                       ('caption', '11111111-1111-1111-1111-111111111110'::uuid)) e(label, id)
    left join lexical x on x.label = e.label and x.rpc = r.rpc and x.id = e.id
    where x.lexical_score is distinct from 1::float;
    if n > 0 then raise exception '% public-text keyword hits were lost', n; end if;

    -- A query with no tokens (empty text, or the photo-only path with
    -- query_text null) returns a null lexical_score for every row.
    select count(*) into n from lexical where label in ('empty', 'photo-only') and lexical_score is not null;
    if n > 0 then raise exception '% rows returned a lexical_score for a query with no tokens', n; end if;

    select count(*) into n from (values ('empty'), ('photo-only')) q(label)
    cross join (values ('match_items_hybrid'), ('match_items_two_tower')) r(rpc)
    left join (select label, rpc, count(*) total from lexical group by label, rpc) c on c.label = q.label and c.rpc = r.rpc
    where c.total is distinct from 2;
    if n > 0 then raise exception '% no-token queries returned the wrong row count', n; end if;

    -- Unmasked rows keep their #124 lexical_score, score and relative order.
    select count(*) into n
    from lexical_before b
    left join lexical a on a.label = b.label and a.rpc = b.rpc and a.id = b.id
    where b.id in ('11111111-1111-1111-1111-111111111101'::uuid, '11111111-1111-1111-1111-111111111110'::uuid)
      and (a.id is null or a.lexical_score is distinct from b.lexical_score or a.score is distinct from b.score);
    if n > 0 then raise exception '% unmasked rows changed lexical_score or score', n; end if;

    select count(*) into n from (
        select label, rpc, id, row_number() over (partition by label, rpc order by rank) pos
        from lexical_before
        where id in ('11111111-1111-1111-1111-111111111101'::uuid, '11111111-1111-1111-1111-111111111110'::uuid)
    ) b
    left join (
        select label, rpc, id, row_number() over (partition by label, rpc order by rank) pos
        from lexical
        where id in ('11111111-1111-1111-1111-111111111101'::uuid, '11111111-1111-1111-1111-111111111110'::uuid)
    ) a on a.label = b.label and a.rpc = b.rpc and a.id = b.id
    where a.pos is distinct from b.pos;
    if n > 0 then raise exception '% unmasked rows changed relative order', n; end if;
end $$;

-- Issue #130: vector scores must not reveal masked title/caption text. Masked
-- rows keep a neutral 0.55 and null image similarity, are returned only behind
-- a public lexical hit, and never shift for a hidden-title query. Controls get
-- distinct vectors so the masked-vs-control check fails on the old code.
update public.items set embedding = pg_temp.vec(0.7, 0.71414), image_embedding = pg_temp.vec(0.6, 0.8)
where id in (select control from masked_pairs);
update public.items set image_embedding = pg_temp.vec(0.2, 0.9798)
where id in (select masked from masked_pairs);

create function pg_temp.vector_rows() returns table (
    label text, rpc text, id uuid, similarity float, text_similarity float, image_similarity float, lexical_score float, score float
) language sql as $$
    with queries(label, text, emb512, emb384) as (values
        ('public', 'cash documents', pg_temp.vec(1, 0), pg_temp.vec384(1, 0)),
        ('hidden', 'cash documents santos 5000', pg_temp.vec(1, 0), pg_temp.vec384(1, 0)),
        ('unrelated', 'zebra', pg_temp.vec(0, 1), pg_temp.vec384(0, 1)),
        ('hidden-only', 'santos 5000', pg_temp.vec(0.9, 0.43589), pg_temp.vec384(0.9, 0.43589)))
    select q.label, 'match_items', m.id, m.similarity, null::float, null::float, null::float, null::float
    from queries q cross join lateral public.match_items(q.emb512, 0.0, 50, null, null, null, q.text) m
    union all select q.label, 'match_items_hybrid', h.id, h.similarity, null::float, null::float, h.lexical_score, h.score
    from queries q cross join lateral public.match_items_hybrid(q.emb512, 0.0, 50, null, null, null, q.text) h
    union all select q.label, 'match_items_two_tower', t.id, null::float, t.text_similarity, t.image_similarity, t.lexical_score, t.score
    from queries q cross join lateral public.match_items_two_tower(q.emb384, q.emb512, 0.0, 50, null, null, null, q.text) t
$$;

create temp table vector_scores as select * from pg_temp.vector_rows();

do $$
declare
    n int;
begin
    -- An unrelated or hidden-only query surfaces no masked row.
    select count(*) into n from vector_scores v
    where v.label in ('unrelated', 'hidden-only') and v.id in (select masked from masked_pairs);
    if n > 0 then raise exception '% unrelated query surfaced a masked row', n; end if;

    -- A public hit keeps the masked row at the neutral score, a hidden term
    -- cannot shift any column, and the control with a distinct vector matches.
    select count(*) into n
    from (values ('match_items'), ('match_items_hybrid'), ('match_items_two_tower')) r(rpc)
    cross join masked_pairs p
    left join vector_scores b on b.label = 'public' and b.rpc = r.rpc and b.id = p.masked
    left join vector_scores h on h.label = 'hidden' and h.rpc = r.rpc and h.id = p.masked
    left join vector_scores c on c.label = 'public' and c.rpc = r.rpc and c.id = p.control
    where b.id is null or h.id is null or c.id is null
       or (b.similarity, b.text_similarity, b.image_similarity, b.lexical_score, b.score)
          is distinct from (h.similarity, h.text_similarity, h.image_similarity, h.lexical_score, h.score)
       or (b.similarity, b.text_similarity, b.image_similarity, b.lexical_score, b.score)
          is distinct from (c.similarity, c.text_similarity, c.image_similarity, c.lexical_score, c.score);
    if n > 0 then raise exception '% masked vector scores diverge or leak hidden text', n; end if;

    -- Neutral columns are populated and the image tower stays hidden.
    select count(*) into n from vector_scores v
    where v.label = 'public' and v.id in (select masked from masked_pairs)
      and ((v.rpc in ('match_items', 'match_items_hybrid') and v.similarity is distinct from 0.55)
        or (v.rpc = 'match_items_two_tower' and (v.text_similarity is distinct from 0.55 or v.image_similarity is not null))
        or (v.rpc <> 'match_items' and v.score is null));
    if n > 0 then raise exception '% masked vector scores were wrong', n; end if;
end $$;

-- Issue #198: Perishable / Food is a canonical category and must stay visible
-- on the public browse surface (it is not masked). An unknown legacy label
-- must still round-trip unchanged instead of being dropped.
insert into public.items (id, ref_code, title, category, status, image_url, holding_office_id, date_received, created_at, is_cash, embedding, text_embedding, search_text) values
    ('11111111-1111-1111-1111-111111111115', 'REF-PERISHABLE', 'Chicken sandwich', 'Perishable / Food', 'held', 'sandwich.jpg', 'office-1', current_date, now(), false, pg_temp.vec(1, 0), pg_temp.vec384(1, 0), lower('Chicken sandwich Perishable / Food')),
    ('11111111-1111-1111-1111-111111111116', 'REF-LEGACY-UNKNOWN', 'Blue scarf', 'School Supplies', 'held', 'scarf.jpg', 'office-1', current_date, now(), false, pg_temp.vec(1, 0), pg_temp.vec384(1, 0), lower('Blue scarf School Supplies'));

do $$
declare
    food_category text;
    food_image text;
    legacy_category text;
begin
    select p.category, p.image_url into food_category, food_image
    from public.list_public_items(50, 0, null, null, null) p
    where p.id = '11111111-1111-1111-1111-111111111115';
    if food_category is distinct from 'Perishable / Food'
       or food_image is distinct from 'sandwich.jpg' then
        raise exception 'perishable category was masked or renamed: % / %', food_category, food_image;
    end if;

    select p.category into legacy_category
    from public.get_item_public('11111111-1111-1111-1111-111111111116') p;
    if legacy_category is distinct from 'School Supplies' then
        raise exception 'unknown legacy category changed: %', legacy_category;
    end if;
end $$;

-- Issue #237: found cash is left out of every public listing, so no result,
-- page or count reveals whether any cash is held. Documents stay masked; the
-- item-page cash rule itself is corrected by the #256 migration loaded next.
-- [AC-1..AC-6 | SPEC-256 | FR-011 | UR-004 | BR-002]
create or replace function public.cosine_similarity_or_null(p_left vector, p_right vector)
returns float language sql immutable set search_path = public, pg_temp as $$
    select case when vector_norm(p_left) > 0 and vector_norm(p_right) > 0 then 1 - (p_left <=> p_right) end
$$;

\ir ../migrations/20261210150000_issue237_hide_cash_from_public_search.sql
-- Issue #256: get_item_public returns a held cash row only to the holding
-- office's active staff and the central admin; every other caller gets the
-- same empty result a released item produces, with no error.
\ir ../migrations/20261211090000_issue256_hide_cash_detail_from_non_staff.sql

-- The get_item_public leg of the earlier results block, run as the anonymous
-- caller now that #256 is applied: the four held non-cash rows are unchanged
-- and both cash rows are gone. The cash rows and their masked projection are
-- still in `expected`, so excluding them here is what fails on the old
-- function that returned cash to everyone.
select pg_temp.as_user(null, null);
create temp table results_get_anon as
    select g.id, g.title, g.category, g.image_url
    from public.items i
    cross join lateral public.get_item_public(i.id) g
    where i.id in (
        '11111111-1111-1111-1111-111111111101'::uuid, '11111111-1111-1111-1111-111111111102'::uuid,
        '11111111-1111-1111-1111-111111111103'::uuid, '11111111-1111-1111-1111-111111111104'::uuid,
        '11111111-1111-1111-1111-111111111105'::uuid, '11111111-1111-1111-1111-111111111110'::uuid);

do $$
declare
    n int;
begin
    select count(*) into n
    from expected e
    left join results_get_anon x on x.id = e.id
    where e.id not in ('11111111-1111-1111-1111-111111111102'::uuid, '11111111-1111-1111-1111-111111111103'::uuid)
      and (x.id is null or x.title is distinct from e.title
           or x.category is distinct from e.category or x.image_url is distinct from e.image_url);
    if n > 0 then raise exception '#256 anon: % missing or wrongly masked expected rows', n; end if;

    select count(*) into n from results_get_anon
    where id in ('11111111-1111-1111-1111-111111111102'::uuid, '11111111-1111-1111-1111-111111111103'::uuid);
    if n > 0 then raise exception '#256 anon: % cash rows returned to the anonymous caller', n; end if;

    select count(*) into n from results_get_anon;
    if n is distinct from 4 then raise exception '#256 anon: expected 4 rows, got %', n; end if;
end $$;

create temp table listings_237 as
    select 'match_items' rpc, q.text, m.id, m.title from (values ('cash'), ('cash documents'), ('umbrella')) q(text)
        cross join lateral public.match_items(pg_temp.vec(1, 0), 0.55, 50, null, null, null, q.text) m
    union all select 'match_items_hybrid', q.text, h.id, h.title from (values ('cash'), ('cash documents'), ('umbrella')) q(text)
        cross join lateral public.match_items_hybrid(pg_temp.vec(1, 0), 0.55, 50, null, null, null, q.text) h
    union all select 'match_items_two_tower', q.text, t.id, t.title from (values ('cash'), ('cash documents'), ('umbrella')) q(text)
        cross join lateral public.match_items_two_tower(pg_temp.vec384(1, 0), pg_temp.vec(1, 0), 0.0, 50, null, null, null, q.text) t
    union all select 'list_public_items', null, p.id, p.title from public.list_public_items(25, 0, null, null, null) p;

do $$
declare
    n int;
begin
    -- No cash row from any listing RPC, even for a query that names cash.
    select count(*) into n from listings_237 l join public.items i on i.id = l.id
    where i.is_cash or i.category = 'Cash' or l.title = 'Cash';
    if n > 0 then raise exception '#237: % cash rows still listed publicly', n; end if;

    -- Documents stay listed (masked) behind a public keyword hit, and an
    -- ordinary item still matches.
    select count(*) into n
    from (values ('match_items'), ('match_items_hybrid'), ('match_items_two_tower')) r(rpc)
    cross join (values ('cash documents', '11111111-1111-1111-1111-111111111104'::uuid, 'Documents / IDs'),
                       ('cash documents', '11111111-1111-1111-1111-111111111105'::uuid, 'Documents / IDs'),
                       ('umbrella', '11111111-1111-1111-1111-111111111101'::uuid, 'Blue umbrella')) e(text, id, title)
    left join listings_237 l on l.rpc = r.rpc and l.text = e.text and l.id = e.id
    where l.title is distinct from e.title;
    if n > 0 then raise exception '#237: % expected non-cash search rows were lost', n; end if;

    -- Browse lists every held non-cash row.
    select count(*) into n from public.items i
    where i.status = 'held' and not i.is_cash and i.category is distinct from 'Cash'
      and i.id not in (select id from listings_237 where rpc = 'list_public_items');
    if n > 0 then raise exception '#237: % held non-cash rows missing from browse', n; end if;

    -- Issue #256: the item page opens cash only for the holding office's
    -- active staff and the central admin, still masked. Every other caller
    -- gets zero rows without an error, exactly like a released item, and
    -- non-cash rows are unchanged for every caller class.
    perform pg_temp.as_user(null, null);
    select count(*) into n from public.get_item_public('11111111-1111-1111-1111-111111111103') g;
    if n <> 0 then raise exception '#256: anonymous caller got % cash rows from get_item_public', n; end if;

    perform pg_temp.as_user('00000000-0000-0000-0000-00000000000a', null);
    select count(*) into n from public.get_item_public('11111111-1111-1111-1111-111111111103') g
    where g.title = 'Cash' and g.category = 'Cash' and g.image_url is null;
    if n <> 1 then raise exception '#256: holding-office staff did not get one masked cash row (got %)', n; end if;

    perform pg_temp.as_user('00000000-0000-0000-0000-00000000000b', null);
    select count(*) into n from public.get_item_public('11111111-1111-1111-1111-111111111103') g;
    if n <> 0 then raise exception '#256: staff of another office got % cash rows', n; end if;

    perform pg_temp.as_user('00000000-0000-0000-0000-00000000000c', null);
    select count(*) into n from public.get_item_public('11111111-1111-1111-1111-111111111103') g;
    if n <> 0 then raise exception '#256: inactive holding-office staff got % cash rows', n; end if;

    perform pg_temp.as_user(null, 'central_admin');
    select count(*) into n from public.get_item_public('11111111-1111-1111-1111-111111111103') g
    where g.title = 'Cash' and g.category = 'Cash' and g.image_url is null;
    if n <> 1 then raise exception '#256: central admin did not get one masked cash row (got %)', n; end if;

    select count(*) into n from public.get_item_public('11111111-1111-1111-1111-111111111101') g
    where g.title = 'Blue umbrella' and g.category = 'General' and g.image_url = 'umbrella.jpg';
    if n <> 1 then raise exception '#256: non-cash row changed for an authorized caller'; end if;
end $$;

-- Issue #213: the split document categories are masked under the generic
-- 'Documents / IDs' label on every public surface — title, category and photo
-- never reveal whether the document is government or campus. Legacy rows keep
-- masking and become generic too. The harness above already carries the
-- auth stand-ins and the received_by_name/auth_user_id columns the latest
-- get_item_public reads, so the #256 cash gate stays in force when the
-- #213 migration is applied next.

insert into public.items (id, ref_code, title, category, status, image_url, holding_office_id, date_received, created_at, is_cash, embedding, text_embedding, search_text) values
    ('11111111-1111-1111-1111-111111111117', 'REF-GOV-ID', 'Ramon Reyes passport', 'Government IDs & Documents', 'held', 'gov-id.jpg', 'office-1', current_date - 1, now(), false, pg_temp.vec(1, 0), pg_temp.vec384(1, 0), lower('Ramon Reyes passport Government IDs & Documents')),
    ('11111111-1111-1111-1111-111111111118', 'REF-CAMPUS-ID', 'Maria Clara UB ID', 'Campus IDs & Documents', 'held', 'campus-id.jpg', 'office-1', current_date - 1, now(), false, pg_temp.vec(1, 0), pg_temp.vec384(1, 0), lower('Maria Clara UB ID Campus IDs & Documents')),
    ('11111111-1111-1111-1111-111111111119', 'REF-FOOD-213', 'Iced tea bottle', 'Food & Perishables', 'held', 'tea.jpg', 'office-1', current_date, now(), false, pg_temp.vec(1, 0), pg_temp.vec384(1, 0), lower('Iced tea bottle Food & Perishables'));

\ir ../migrations/20261211120000_issue213_category_taxonomy.sql

do $$
declare
    n int;
begin
    -- Browse and detail: both new ID categories, and the legacy Document/ID
    -- row, surface only as the generic masked label with no photo.
    select count(*) into n
    from (values ('11111111-1111-1111-1111-111111111117'::uuid),
                 ('11111111-1111-1111-1111-111111111118'::uuid),
                 ('11111111-1111-1111-1111-111111111105'::uuid)) e(id)
    cross join (values ('browse'), ('detail')) s(src)
    left join public.list_public_items(50, 0, null, null, null) p
      on s.src = 'browse' and p.id = e.id
    left join public.get_item_public(e.id) g
      on s.src = 'detail'
    where coalesce(p.title, g.title) is distinct from 'Documents / IDs'
       or coalesce(p.category, g.category) is distinct from 'Documents / IDs'
       or coalesce(p.image_url, g.image_url) is not null;
    if n > 0 then raise exception '#213: % browse/detail rows not generically masked', n; end if;

    -- Search: a public 'documents' query finds both new categories behind the
    -- generic label, while subtype or hidden-title words score nothing.
    select count(*) into n
    from (values ('match_items'), ('match_items_hybrid'), ('match_items_two_tower')) r(rpc)
    cross join (values ('11111111-1111-1111-1111-111111111117'::uuid),
                         ('11111111-1111-1111-1111-111111111118'::uuid)) e(id)
    left join (
        select 'match_items' rpc, m.id, m.title, m.category, m.image_url
        from public.match_items(pg_temp.vec(1, 0), 0.55, 50, null, null, null, 'documents') m
        union all
        select 'match_items_hybrid', h.id, h.title, h.category, h.image_url
        from public.match_items_hybrid(pg_temp.vec(1, 0), 0.55, 50, null, null, null, 'documents') h
        union all
        select 'match_items_two_tower', t.id, t.title, t.category, t.image_url
        from public.match_items_two_tower(pg_temp.vec384(1, 0), null, 0.0, 50, null, null, null, 'documents') t
    ) x on x.rpc = r.rpc and x.id = e.id
    where x.id is null or x.title is distinct from 'Documents / IDs'
       or x.category is distinct from 'Documents / IDs' or x.image_url is not null;
    if n > 0 then raise exception '#213: % search rows not generically masked', n; end if;

    select count(*) into n
    from (values ('match_items'), ('match_items_hybrid'), ('match_items_two_tower')) r(rpc)
    cross join (values ('11111111-1111-1111-1111-111111111117'::uuid),
                         ('11111111-1111-1111-1111-111111111118'::uuid)) e(id)
    left join (
        select 'match_items' rpc, m.id
        from public.match_items(pg_temp.vec(1, 0), 0.55, 50, null, null, null, 'government campus passport ramon') m
        union all
        select 'match_items_hybrid', h.id
        from public.match_items_hybrid(pg_temp.vec(1, 0), 0.55, 50, null, null, null, 'government campus passport ramon') h
        union all
        select 'match_items_two_tower', t.id
        from public.match_items_two_tower(pg_temp.vec384(1, 0), null, 0.0, 50, null, null, null, 'government campus passport ramon') t
    ) x on x.rpc = r.rpc and x.id = e.id
    where x.id is not null;
    if n > 0 then raise exception '#213: % subtype/hidden queries surfaced a masked row', n; end if;

    -- Food & Perishables is not masked: the new label and photo stay public.
    select count(*) into n from public.list_public_items(50, 0, null, null, null) p
    where p.id = '11111111-1111-1111-1111-111111111119'
      and p.category = 'Food & Perishables' and p.image_url = 'tea.jpg';
    if n <> 1 then raise exception '#213: Food & Perishables was masked or renamed'; end if;

    -- Cash stays out of browse entirely after the masking change.
    select count(*) into n from public.list_public_items(50, 0, null, null, null) p
    where p.category = 'Cash' or p.title = 'Cash';
    if n > 0 then raise exception '#213: % cash rows leaked into browse', n; end if;

    -- The #256 cash gate on get_item_public survives the #213 migration:
    -- carried-forward bodies must not reopen the cash detail page.
    perform pg_temp.as_user(null, null);
    select count(*) into n from public.get_item_public('11111111-1111-1111-1111-111111111103') g;
    if n <> 0 then raise exception '#213: #256 cash gate on get_item_public was reverted'; end if;
end $$;

-- Issue #213: the split document categories are masked under the generic
-- 'Documents / IDs' label on every public surface — title, category and photo
-- never reveal whether the document is government or campus. Legacy rows keep
-- masking and become generic too. The latest get_item_public reads
-- auth.jwt()/auth.uid(), offices.auth_user_id and items.received_by_name, so
-- the minimal tables above gain stand-ins before the migration is applied.
alter table public.items add column received_by_name text;
alter table public.offices add column auth_user_id uuid, add column status text;
do $$
begin
    if not exists (select 1 from pg_namespace where nspname = 'auth') then
        create schema auth;
    end if;
end $$;
create or replace function auth.jwt() returns jsonb
language sql immutable as $$ select '{"app_metadata": {"role": ""}}'::jsonb $$;
create or replace function auth.uid() returns uuid
language sql immutable as $$ select null::uuid $$;

insert into public.items (id, ref_code, title, category, status, image_url, holding_office_id, date_received, created_at, is_cash, embedding, text_embedding, search_text) values
    ('11111111-1111-1111-1111-111111111117', 'REF-GOV-ID', 'Ramon Reyes passport', 'Government IDs & Documents', 'held', 'gov-id.jpg', 'office-1', current_date - 1, now(), false, pg_temp.vec(1, 0), pg_temp.vec384(1, 0), lower('Ramon Reyes passport Government IDs & Documents')),
    ('11111111-1111-1111-1111-111111111118', 'REF-CAMPUS-ID', 'Maria Clara UB ID', 'Campus IDs & Documents', 'held', 'campus-id.jpg', 'office-1', current_date - 1, now(), false, pg_temp.vec(1, 0), pg_temp.vec384(1, 0), lower('Maria Clara UB ID Campus IDs & Documents')),
    ('11111111-1111-1111-1111-111111111119', 'REF-FOOD-213', 'Iced tea bottle', 'Food & Perishables', 'held', 'tea.jpg', 'office-1', current_date, now(), false, pg_temp.vec(1, 0), pg_temp.vec384(1, 0), lower('Iced tea bottle Food & Perishables'));

\ir ../migrations/20261211120000_issue213_category_taxonomy.sql

do $$
declare
    n int;
begin
    -- Browse and detail: both new ID categories, and the legacy Document/ID
    -- row, surface only as the generic masked label with no photo.
    select count(*) into n
    from (values ('11111111-1111-1111-1111-111111111117'::uuid),
                 ('11111111-1111-1111-1111-111111111118'::uuid),
                 ('11111111-1111-1111-1111-111111111105'::uuid)) e(id)
    cross join (values ('browse'), ('detail')) s(src)
    left join public.list_public_items(50, 0, null, null, null) p
      on s.src = 'browse' and p.id = e.id
    left join public.get_item_public(e.id) g
      on s.src = 'detail'
    where coalesce(p.title, g.title) is distinct from 'Documents / IDs'
       or coalesce(p.category, g.category) is distinct from 'Documents / IDs'
       or coalesce(p.image_url, g.image_url) is not null;
    if n > 0 then raise exception '#213: % browse/detail rows not generically masked', n; end if;

    -- Search: a public 'documents' query finds both new categories behind the
    -- generic label, while subtype or hidden-title words score nothing.
    select count(*) into n
    from (values ('match_items'), ('match_items_hybrid'), ('match_items_two_tower')) r(rpc)
    cross join (values ('11111111-1111-1111-1111-111111111117'::uuid),
                         ('11111111-1111-1111-1111-111111111118'::uuid)) e(id)
    left join (
        select 'match_items' rpc, m.id, m.title, m.category, m.image_url
        from public.match_items(pg_temp.vec(1, 0), 0.55, 50, null, null, null, 'documents') m
        union all
        select 'match_items_hybrid', h.id, h.title, h.category, h.image_url
        from public.match_items_hybrid(pg_temp.vec(1, 0), 0.55, 50, null, null, null, 'documents') h
        union all
        select 'match_items_two_tower', t.id, t.title, t.category, t.image_url
        from public.match_items_two_tower(pg_temp.vec384(1, 0), null, 0.0, 50, null, null, null, 'documents') t
    ) x on x.rpc = r.rpc and x.id = e.id
    where x.id is null or x.title is distinct from 'Documents / IDs'
       or x.category is distinct from 'Documents / IDs' or x.image_url is not null;
    if n > 0 then raise exception '#213: % search rows not generically masked', n; end if;

    select count(*) into n
    from (values ('match_items'), ('match_items_hybrid'), ('match_items_two_tower')) r(rpc)
    cross join (values ('11111111-1111-1111-1111-111111111117'::uuid),
                         ('11111111-1111-1111-1111-111111111118'::uuid)) e(id)
    left join (
        select 'match_items' rpc, m.id
        from public.match_items(pg_temp.vec(1, 0), 0.55, 50, null, null, null, 'government campus passport ramon') m
        union all
        select 'match_items_hybrid', h.id
        from public.match_items_hybrid(pg_temp.vec(1, 0), 0.55, 50, null, null, null, 'government campus passport ramon') h
        union all
        select 'match_items_two_tower', t.id
        from public.match_items_two_tower(pg_temp.vec384(1, 0), null, 0.0, 50, null, null, null, 'government campus passport ramon') t
    ) x on x.rpc = r.rpc and x.id = e.id
    where x.id is not null;
    if n > 0 then raise exception '#213: % subtype/hidden queries surfaced a masked row', n; end if;

    -- Food & Perishables is not masked: the new label and photo stay public.
    select count(*) into n from public.list_public_items(50, 0, null, null, null) p
    where p.id = '11111111-1111-1111-1111-111111111119'
      and p.category = 'Food & Perishables' and p.image_url = 'tea.jpg';
    if n <> 1 then raise exception '#213: Food & Perishables was masked or renamed'; end if;

    -- Cash stays out of browse entirely after the masking change.
    select count(*) into n from public.list_public_items(50, 0, null, null, null) p
    where p.category = 'Cash' or p.title = 'Cash';
    if n > 0 then raise exception '#213: % cash rows leaked into browse', n; end if;
end $$;
