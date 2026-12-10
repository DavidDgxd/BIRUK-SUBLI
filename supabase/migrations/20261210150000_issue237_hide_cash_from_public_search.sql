-- Issue #237: found cash is never a public search or browse result.
--
-- Cash rows were masked to an identical "Cash" row each, but the number of
-- rows still showed how many cash items were held. The four public listing
-- RPCs now leave cash out entirely, so no result, page or count reveals
-- whether any cash is held. The search page shows one "ask at the counter"
-- card for cash searches instead, whether or not any cash is held.
--
-- get_item_public is unchanged: staff open cash items through the same page,
-- and an item id is only reachable from a listing, which no longer has cash.
-- Staff views (cash reminders, the held-items list) read other paths and are
-- unchanged. Signatures and return types are unchanged, so existing grants
-- carry over; the revoke/grant lines are repeated so the file stands alone.

create or replace function public.match_items (
    query_embedding vector(512),
    match_threshold float default 0.55,
    match_count int default 15,
    filter_office text default null,
    date_from date default null,
    date_to date default null,
    query_text text default null
)
returns table (
    id uuid,
    ref_code text,
    title text,
    category text,
    status text,
    image_url text,
    holding_office_id text,
    holding_office_name text,
    counter_hours text,
    office_address text,
    created_at timestamptz,
    similarity float
)
language sql stable
security definer
set search_path = public, pg_temp
as $$
    with input as (select public.search_tokens(query_text) as tokens)
    select
        items.id,
        items.ref_code,
        public.mask_public_title(items.title, items.category, items.is_cash) as title,
        case when items.is_cash or items.category = 'Cash' then 'Cash' else items.category end as category,
        items.status,
        public.mask_public_image_url(items.image_url, items.category, items.is_cash) as image_url,
        items.holding_office_id,
        offices.name as holding_office_name,
        offices.counter_hours,
        offices.address as office_address,
        items.created_at,
        sims.similarity
    from public.items
    join public.offices on items.holding_office_id = offices.id
    cross join input
    cross join lateral (
        select public.mask_public_similarity(public.cosine_similarity_or_null(items.embedding, query_embedding),
            items.category, items.is_cash) as similarity
    ) as sims
    cross join lateral (
        select public.mask_public_search_text(items.search_text, items.category, items.is_cash) as search_text
    ) as src
    cross join lateral (
        select coalesce(max(case when src.search_text ~ ('\m' || token || '\M') then 1.0 else 0.0 end), 0.0)::float as lexical_score
        from unnest(input.tokens) as token
    ) as lexical
    where
        -- Released/resolved rows (and the other terminal custody states, a
        -- paid-out cash reward included) are not live results, even though
        -- their embeddings remain stored.
        items.status not in ('released', 'paid_to_finder', 'resolved', 'transferred', 'disposed')
        -- Found cash is never a public result (#237); the page shows one
        -- "ask at the counter" card for cash searches instead.
        and public.mask_public_kind(items.category, items.is_cash) is distinct from 'cash'
        and (public.mask_public_kind(items.category, items.is_cash) is null
             or lexical.lexical_score >= 0.5)
        and (filter_office is null or items.holding_office_id = filter_office)
        and (date_from is null or items.date_received >= date_from)
        and (date_to is null or items.date_received <= date_to)
        -- Hard floor: callers may raise the bar but never drop below 0.55.
        and sims.similarity >= greatest(match_threshold, 0.55)
    order by sims.similarity desc, items.date_received desc, items.id desc
    limit match_count;
$$;

revoke all on function public.match_items(vector, double precision, integer, text, date, date, text) from public;
grant execute on function public.match_items(vector, double precision, integer, text, date, date, text)
    to anon, authenticated, service_role;

create or replace function public.match_items_hybrid (
    query_embedding vector(512),
    match_threshold float default 0.55,
    match_count int default 15,
    filter_office text default null,
    date_from date default null,
    date_to date default null,
    query_text text default null
)
returns table (
    id uuid,
    ref_code text,
    title text,
    category text,
    status text,
    image_url text,
    holding_office_id text,
    holding_office_name text,
    counter_hours text,
    office_address text,
    created_at timestamptz,
    similarity float,
    lexical_score float,
    score float
)
language sql stable
security definer
set search_path = public, pg_temp
as $$
    with input as (
        select public.search_tokens(query_text) as tokens
    )
    select
        items.id,
        items.ref_code,
        public.mask_public_title(items.title, items.category, items.is_cash) as title,
        case when items.is_cash or items.category = 'Cash' then 'Cash' else items.category end as category,
        items.status,
        public.mask_public_image_url(items.image_url, items.category, items.is_cash) as image_url,
        items.holding_office_id,
        offices.name as holding_office_name,
        offices.counter_hours,
        offices.address as office_address,
        items.created_at,
        sims.similarity,
        -- A photo-only query has no tokens, so there is nothing to match
        -- lexically. Return null instead of 0 so the client falls back to its
        -- vector floor rather than demanding a strong score with no lexical hit.
        case
            when cardinality(input.tokens) = 0 then null
            else lexical.lexical_score
        end as lexical_score,
        sims.similarity
            + 0.25 * coalesce(lexical.lexical_score, 0) as score
    from public.items
    join public.offices on items.holding_office_id = offices.id
    cross join input
    cross join lateral (
        select public.mask_public_similarity(
            public.cosine_similarity_or_null(items.embedding, query_embedding),
            items.category, items.is_cash
        ) as similarity
    ) as sims
    cross join lateral (
        select public.mask_public_search_text(
            items.search_text, items.category, items.is_cash
        ) as search_text
    ) as src
    cross join lateral (
        select greatest(
            coalesce(
                (
                    select max(
                        case
                            when src.search_text ~ ('\m' || token || '\M')
                            then 1.0
                            else 0.0
                        end
                    )
                    from unnest(input.tokens) as token
                ),
                0.0
            ),
            coalesce(
                similarity(
                    src.search_text,
                    lower(coalesce(query_text, ''))
                ),
                0.0
            )
        )::float as lexical_score
    ) as lexical
    where
        items.status not in ('released', 'paid_to_finder', 'resolved', 'transferred', 'disposed')
        -- Found cash is never a public result (#237); the page shows one
        -- "ask at the counter" card for cash searches instead.
        and public.mask_public_kind(items.category, items.is_cash) is distinct from 'cash'
        and (public.mask_public_kind(items.category, items.is_cash) is null
             or lexical.lexical_score >= 0.5)
        and (filter_office is null or items.holding_office_id = filter_office)
        and (date_from is null or items.date_received >= date_from)
        and (date_to is null or items.date_received <= date_to)
        and sims.similarity >= greatest(match_threshold, 0.55)
    order by score desc, items.date_received desc, items.id desc
    limit match_count;
$$;

revoke all on function public.match_items_hybrid(
    vector, double precision, integer, text, date, date, text
) from public;
grant execute on function public.match_items_hybrid(
    vector, double precision, integer, text, date, date, text
) to anon, authenticated, service_role;

create or replace function public.match_items_two_tower (
    query_text_embedding vector(384) default null,
    query_image_embedding vector(512) default null,
    match_threshold float default 0.30,
    match_count int default 15,
    filter_office text default null,
    date_from date default null,
    date_to date default null,
    query_text text default null
)
returns table (
    id uuid,
    ref_code text,
    title text,
    category text,
    status text,
    image_url text,
    holding_office_id text,
    holding_office_name text,
    counter_hours text,
    office_address text,
    created_at timestamptz,
    text_similarity float,
    image_similarity float,
    lexical_score float,
    score float
)
language sql stable
security definer
set search_path = public, pg_temp
as $$
    with input as (
        select public.search_tokens(query_text) as tokens
    )
    select
        items.id,
        items.ref_code,
        public.mask_public_title(items.title, items.category, items.is_cash) as title,
        case when items.is_cash or items.category = 'Cash' then 'Cash' else items.category end as category,
        items.status,
        public.mask_public_image_url(items.image_url, items.category, items.is_cash) as image_url,
        items.holding_office_id,
        offices.name as holding_office_name,
        offices.counter_hours,
        offices.address as office_address,
        items.created_at,
        sims.text_similarity,
        sims.image_similarity,
        -- A photo-only query has no tokens, so there is nothing to match
        -- lexically. Return null instead of 0 so the client falls back to its
        -- vector floor rather than demanding a strong score with no lexical hit.
        case
            when cardinality(input.tokens) = 0 then null
            else lexical.lexical_score
        end as lexical_score,
        vector_score.value + 0.25 * coalesce(lexical.lexical_score, 0) as score
    from public.items
    join public.offices on items.holding_office_id = offices.id
    cross join input
    cross join lateral (
        select
            case when query_text_embedding is not null then public.mask_public_similarity(
                public.cosine_similarity_or_null(items.text_embedding, query_text_embedding),
                items.category, items.is_cash) end as text_similarity,
            case when query_image_embedding is not null then public.mask_public_image_similarity(
                public.cosine_similarity_or_null(items.image_embedding, query_image_embedding),
                items.category, items.is_cash) end as image_similarity
    ) as sims
    cross join lateral (
        select case
            when sims.text_similarity is not null
                 and sims.image_similarity is not null
            then 0.65 * sims.text_similarity + 0.35 * sims.image_similarity
            when sims.text_similarity is not null then sims.text_similarity
            else sims.image_similarity
        end as value
    ) as vector_score
    cross join lateral (
        select public.mask_public_search_text(
            items.search_text, items.category, items.is_cash
        ) as search_text
    ) as src
    cross join lateral (
        select greatest(
            coalesce(
                (
                    select max(
                        case
                            when src.search_text ~ ('\m' || token || '\M')
                            then 1.0
                            else 0.0
                        end
                    )
                    from unnest(input.tokens) as token
                ),
                0.0
            ),
            coalesce(
                similarity(
                    src.search_text,
                    lower(coalesce(query_text, ''))
                ),
                0.0
            )
        )::float as lexical_score
    ) as lexical
    where
        items.status not in ('released', 'paid_to_finder', 'resolved', 'transferred', 'disposed')
        -- Found cash is never a public result (#237); the page shows one
        -- "ask at the counter" card for cash searches instead.
        and public.mask_public_kind(items.category, items.is_cash) is distinct from 'cash'
        and (
            (query_text_embedding is not null
             and (public.mask_public_kind(items.category, items.is_cash) is not null
                  or items.text_embedding is not null))
            or (query_image_embedding is not null and items.image_embedding is not null)
        )
        and (public.mask_public_kind(items.category, items.is_cash) is null
             or lexical.lexical_score >= 0.5)
        and (filter_office is null or items.holding_office_id = filter_office)
        and (date_from is null or items.date_received >= date_from)
        and (date_to is null or items.date_received <= date_to)
        and vector_score.value >= match_threshold
    order by score desc, items.date_received desc, items.id desc
    limit match_count;
$$;

revoke all on function public.match_items_two_tower(
    vector, vector, double precision, integer, text, date, date, text
) from public;
grant execute on function public.match_items_two_tower(
    vector, vector, double precision, integer, text, date, date, text
) to anon, authenticated, service_role;

create or replace function public.list_public_items (
    p_limit int default 12, p_offset int default 0, p_office text default null,
    p_date_from date default null, p_date_to date default null
)
returns table (id uuid, title text, category text, status text, image_url text, date_received date, holding_office_id text, holding_office_name text)
language sql stable security definer set search_path = public, pg_temp
as $$
    select items.id,
        case
            when items.is_cash or items.category = 'Cash' then 'Cash'
            when lower(btrim(items.category)) in ('documents / ids', 'document/id') then 'Documents / IDs'
            else items.title
        end as title,
        case when items.is_cash or items.category = 'Cash' then 'Cash' else items.category end as category,
        items.status,
        case when items.is_cash or items.category = 'Cash' or lower(btrim(items.category)) in ('documents / ids', 'document/id') then null else items.image_url end as image_url,
        items.date_received, items.holding_office_id, offices.name as holding_office_name
    from public.items join public.offices on items.holding_office_id = offices.id
    where items.status = 'held'
      -- Found cash is never listed publicly (#237).
      and public.mask_public_kind(items.category, items.is_cash) is distinct from 'cash'
      and (p_office is null or items.holding_office_id = p_office)
      and (p_date_from is null or items.date_received >= p_date_from)
      and (p_date_to is null or items.date_received <= p_date_to)
    order by items.date_received desc, items.id desc
    limit least(greatest(p_limit, 1), 25) offset greatest(p_offset, 0);
$$;
revoke all on function public.list_public_items(integer, integer, text, date, date) from public;
grant execute on function public.list_public_items(integer, integer, text, date, date) to anon, authenticated, service_role;
