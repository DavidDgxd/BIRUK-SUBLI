-- ============================================================================
-- #152: zero-norm embeddings can no longer be stored or ranked.
--
-- pgvector's cosine distance against a zero vector is NaN, and in Postgres
-- NaN passes every `>=` floor and sorts first. One all-zero item vector would
-- top every public search; one all-zero query would rank arbitrary rows.
-- match_lost_reports already guards both sides (#147, PR #149). This closes
-- the rest at the root:
--
--   1. Write time: a trigger on items, lost_reports and found_reports rejects
--      an all-zero vector with 22023, whichever path writes it (RPCs, the
--      service-role backfill scripts, or a direct table edit).
--   2. Read time: the three public search RPCs score through
--      cosine_similarity_or_null(), which returns null when either side has
--      zero length, so a stored degenerate row can never surface.
--      mask_public_similarity still pins Cash and Documents / IDs rows to
--      their fixed 0.55, so those keep matching on keywords exactly as before.
--   3. Cleanup: existing all-zero item and found-report vectors become null.
--      lost_reports.embedding is NOT NULL, so those rows are left as they are;
--      match_lost_reports already skips them.
--
-- Signatures, masking, SECURITY DEFINER, floors and ranking are unchanged.
-- ============================================================================

-- Cosine similarity, or null when either side is missing or has zero length.
-- pgvector already refuses NaN and infinite components, so zero length is the
-- one degenerate case. Only the SECURITY DEFINER search RPCs call it, as their
-- owner, so no client role needs EXECUTE.
create or replace function public.cosine_similarity_or_null(p_left vector, p_right vector)
returns float
language sql
immutable
set search_path = public, pg_temp
as $$
    select case
        when vector_norm(p_left) > 0 and vector_norm(p_right) > 0
            then 1 - (p_left <=> p_right)
    end
$$;
revoke all on function public.cosine_similarity_or_null(vector, vector) from public;

-- 3. Cleanup first, so the triggers below never see an old degenerate row.
update public.items set embedding = null
 where vector_norm(embedding) = 0;
update public.items set text_embedding = null
 where vector_norm(text_embedding) = 0;
update public.items set image_embedding = null
 where vector_norm(image_embedding) = 0;
update public.found_reports set embedding = null
 where vector_norm(embedding) = 0;

-- 1. Write-time rejection. vector_norm is called inline because a trigger's
-- function calls run as the writing role (anon, authenticated or service_role).
-- The column checks are nested per table because a plpgsql expression that
-- names new.text_embedding fails on a table without that column.
create or replace function public.reject_zero_norm_embeddings()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
    if new.embedding is not null and vector_norm(new.embedding) = 0 then
        raise exception 'A zero-length embedding cannot be stored on %.', tg_table_name
            using errcode = '22023';
    end if;
    if tg_table_name = 'items' then
        if (new.text_embedding is not null and vector_norm(new.text_embedding) = 0)
           or (new.image_embedding is not null and vector_norm(new.image_embedding) = 0) then
            raise exception 'A zero-length embedding cannot be stored on items.'
                using errcode = '22023';
        end if;
    end if;
    return new;
end;
$$;
revoke all on function public.reject_zero_norm_embeddings() from public;

drop trigger if exists items_reject_zero_norm_embeddings on public.items;
create trigger items_reject_zero_norm_embeddings
    before insert or update of embedding, text_embedding, image_embedding
    on public.items
    for each row execute function public.reject_zero_norm_embeddings();

drop trigger if exists lost_reports_reject_zero_norm_embeddings on public.lost_reports;
create trigger lost_reports_reject_zero_norm_embeddings
    before insert or update of embedding
    on public.lost_reports
    for each row execute function public.reject_zero_norm_embeddings();

drop trigger if exists found_reports_reject_zero_norm_embeddings on public.found_reports;
create trigger found_reports_reject_zero_norm_embeddings
    before insert or update of embedding
    on public.found_reports
    for each row execute function public.reject_zero_norm_embeddings();

-- 2. Read-time guard: the US-34 definitions
-- (20261129140000_us34_exclude_payout_from_search.sql) with every cosine
-- routed through cosine_similarity_or_null().

create or replace function public.match_items(
    query_embedding vector(512), match_threshold float default 0.55, match_count int default 15, filter_office text default null,
    date_from date default null, date_to date default null, query_text text default null
) returns table (
    id uuid, ref_code text, title text, category text, status text, image_url text, holding_office_id text,
    holding_office_name text, counter_hours text, office_address text, created_at timestamptz, similarity float
) language sql stable security definer set search_path = public, pg_temp as $$
    select items.id, items.ref_code,
        public.mask_public_title(items.title, items.category, items.is_cash) as title,
        case when items.is_cash or items.category = 'Cash' then 'Cash' else items.category end as category,
        items.status, public.mask_public_image_url(items.image_url, items.category, items.is_cash) as image_url,
        items.holding_office_id, offices.name as holding_office_name, offices.counter_hours,
        offices.address as office_address, items.created_at, sims.similarity
    from public.items
    join public.offices on items.holding_office_id = offices.id
    cross join lateral (
        select public.mask_public_similarity(public.cosine_similarity_or_null(items.embedding, query_embedding), items.category, items.is_cash) as similarity
    ) as sims
    cross join lateral (
        select coalesce(max(case when public.mask_public_search_text(items.search_text, items.category, items.is_cash) ~ ('\m' || token || '\M') then 1.0 else 0.0 end), 0.0)::float as lexical_score
        from unnest(public.search_tokens(query_text)) as token
    ) as lexical
    where items.status not in ('released', 'paid_to_finder', 'resolved', 'transferred', 'disposed')
      and (public.mask_public_kind(items.category, items.is_cash) is null or lexical.lexical_score >= 0.5)
      and (filter_office is null or items.holding_office_id = filter_office)
      and (date_from is null or items.date_received >= date_from) and (date_to is null or items.date_received <= date_to)
      and sims.similarity >= greatest(match_threshold, 0.55)
    order by sims.similarity desc, items.date_received desc, items.id desc
    limit match_count;
$$;
revoke all on function public.match_items(vector, double precision, integer, text, date, date, text) from public;
grant execute on function public.match_items(vector, double precision, integer, text, date, date, text) to anon, authenticated, service_role;

create or replace function public.match_items_hybrid(
    query_embedding vector(512), match_threshold float default 0.55, match_count int default 15, filter_office text default null,
    date_from date default null, date_to date default null, query_text text default null
) returns table (
    id uuid, ref_code text, title text, category text, status text, image_url text, holding_office_id text,
    holding_office_name text, counter_hours text, office_address text, created_at timestamptz,
    similarity float, lexical_score float, score float
) language sql stable security definer set search_path = public, pg_temp as $$
    select items.id, items.ref_code,
        public.mask_public_title(items.title, items.category, items.is_cash) as title,
        case when items.is_cash or items.category = 'Cash' then 'Cash' else items.category end as category,
        items.status, public.mask_public_image_url(items.image_url, items.category, items.is_cash) as image_url,
        items.holding_office_id, offices.name as holding_office_name, offices.counter_hours,
        offices.address as office_address, items.created_at, sims.similarity,
        case when cardinality(public.search_tokens(query_text)) = 0 then null else lexical.lexical_score end as lexical_score,
        sims.similarity + 0.25 * coalesce(lexical.lexical_score, 0) as score
    from public.items
    join public.offices on items.holding_office_id = offices.id
    cross join lateral (
        select public.mask_public_similarity(public.cosine_similarity_or_null(items.embedding, query_embedding), items.category, items.is_cash) as similarity
    ) as sims
    cross join lateral (
        select greatest(
            coalesce((select max(case when public.mask_public_search_text(items.search_text, items.category, items.is_cash) ~ ('\m' || token || '\M') then 1.0 else 0.0 end)
                      from unnest(public.search_tokens(query_text)) as token), 0.0),
            coalesce(similarity(public.mask_public_search_text(items.search_text, items.category, items.is_cash), lower(coalesce(query_text, ''))), 0.0)
        )::float as lexical_score
    ) as lexical
    where items.status not in ('released', 'paid_to_finder', 'resolved', 'transferred', 'disposed')
      and (public.mask_public_kind(items.category, items.is_cash) is null or lexical.lexical_score >= 0.5)
      and (filter_office is null or items.holding_office_id = filter_office)
      and (date_from is null or items.date_received >= date_from) and (date_to is null or items.date_received <= date_to)
      and sims.similarity >= greatest(match_threshold, 0.55)
    order by score desc, items.date_received desc, items.id desc
    limit match_count;
$$;
revoke all on function public.match_items_hybrid(vector, double precision, integer, text, date, date, text) from public;
grant execute on function public.match_items_hybrid(vector, double precision, integer, text, date, date, text) to anon, authenticated, service_role;

create or replace function public.match_items_two_tower(
    query_text_embedding vector(384) default null, query_image_embedding vector(512) default null,
    match_threshold float default 0.30, match_count int default 15, filter_office text default null,
    date_from date default null, date_to date default null, query_text text default null
) returns table (
    id uuid, ref_code text, title text, category text, status text, image_url text, holding_office_id text,
    holding_office_name text, counter_hours text, office_address text, created_at timestamptz,
    text_similarity float, image_similarity float, lexical_score float, score float
) language sql stable security definer set search_path = public, pg_temp as $$
    select items.id, items.ref_code,
        public.mask_public_title(items.title, items.category, items.is_cash) as title,
        case when items.is_cash or items.category = 'Cash' then 'Cash' else items.category end as category,
        items.status, public.mask_public_image_url(items.image_url, items.category, items.is_cash) as image_url,
        items.holding_office_id, offices.name as holding_office_name, offices.counter_hours,
        offices.address as office_address, items.created_at, sims.text_similarity, sims.image_similarity,
        case when cardinality(public.search_tokens(query_text)) = 0 then null else lexical.lexical_score end as lexical_score,
        vector_score.value + 0.25 * coalesce(lexical.lexical_score, 0) as score
    from public.items
    join public.offices on items.holding_office_id = offices.id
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
        select case when sims.text_similarity is not null and sims.image_similarity is not null
            then 0.65 * sims.text_similarity + 0.35 * sims.image_similarity
            when sims.text_similarity is not null then sims.text_similarity else sims.image_similarity end as value
    ) as vector_score
    cross join lateral (
        select greatest(
            coalesce((select max(case when public.mask_public_search_text(items.search_text, items.category, items.is_cash) ~ ('\m' || token || '\M') then 1.0 else 0.0 end)
                      from unnest(public.search_tokens(query_text)) as token), 0.0),
            coalesce(similarity(public.mask_public_search_text(items.search_text, items.category, items.is_cash), lower(coalesce(query_text, ''))), 0.0)
        )::float as lexical_score
    ) as lexical
    where items.status not in ('released', 'paid_to_finder', 'resolved', 'transferred', 'disposed')
      and ((query_text_embedding is not null and (public.mask_public_kind(items.category, items.is_cash) is not null or items.text_embedding is not null))
           or (query_image_embedding is not null and items.image_embedding is not null))
      and (public.mask_public_kind(items.category, items.is_cash) is null or lexical.lexical_score >= 0.5)
      and (filter_office is null or items.holding_office_id = filter_office)
      and (date_from is null or items.date_received >= date_from) and (date_to is null or items.date_received <= date_to)
      and vector_score.value >= match_threshold
    order by score desc, items.date_received desc, items.id desc
    limit match_count;
$$;
revoke all on function public.match_items_two_tower(vector, vector, double precision, integer, text, date, date, text) from public;
grant execute on function public.match_items_two_tower(vector, vector, double precision, integer, text, date, date, text) to anon, authenticated, service_role;
