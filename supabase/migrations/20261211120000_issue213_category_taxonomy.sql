-- Issue #213: concrete item category taxonomy with handling classes.
--
-- The vague intake list (General, Electronics, Bags & Wallets, Documents / IDs,
-- Keys, Personal Accessories, Clothing, Perishable / Food, Cash, Other) is
-- replaced in web/src/lib/categories.js by sixteen concrete categories, each
-- mapped to exactly one handling class there (valuable, sensitive, perishable,
-- general, or cash). This migration is the database half of that change and
-- must be applied BEFORE the web release that starts offering the new labels:
-- the masking helpers learn the two new ID spellings first, so a new category
-- can never reach a public surface unmasked.
--
-- Documents are split into Government IDs & Documents and Campus IDs & Documents
-- (they are routed differently), but both stay masked publicly under the single
-- generic label 'Documents / IDs': title, category, photo and search text never
-- reveal which kind of document an item is. Legacy spellings ('documents / ids',
-- 'document/id') stay in the masked set, so older rows remain masked and
-- renderable. No rows are rewritten: splits like the old Documents / IDs and
-- Bags & Wallets cannot be guessed, and web/src/lib/categories.js keeps those
-- legacy strings intact for display instead.
--
-- The search and browse bodies below are the latest definitions (#237 for
-- match_items* and list_public_items, US-43 and the #256 cash gate for
-- get_item_public, #197 for submit_staff_custody) carried forward verbatim
-- except for the widened document set and the generic public category.
-- Signatures, return types, SECURITY DEFINER, pinned search_path and grants
-- are unchanged.
--
-- submit_staff_custody below is the latest definition (the #197 terms
-- version, p_terms_version included) carried forward with the 'Other'
-- default; the test_staff_terms_sql mirror check follows the latest
-- definition, so schema.sql keeps this exact body.

-- One definition of which rows are masked, shared by every helper. 'cash',
-- 'documents', or null for an unmasked row. The two #213 ID labels join the
-- legacy spellings in the documents set.
create or replace function public.mask_public_kind(p_category text, p_is_cash boolean)
returns text language sql immutable set search_path = public as $$
    select case
        when coalesce(p_is_cash, false) or p_category = 'Cash' then 'cash'
        when lower(btrim(coalesce(p_category, ''))) in ('documents / ids', 'document/id', 'government ids & documents', 'campus ids & documents') then 'documents'
    end
$$;
revoke all on function public.mask_public_kind(text, boolean) from public;

create or replace function public.mask_public_title(p_title text, p_category text, p_is_cash boolean)
returns text language sql immutable set search_path = public as $$
    select case public.mask_public_kind(p_category, p_is_cash)
        when 'cash' then 'Cash'
        when 'documents' then 'Documents / IDs'
        else p_title
    end
$$;
create or replace function public.mask_public_image_url(p_image_url text, p_category text, p_is_cash boolean)
returns text language sql immutable set search_path = public as $$
    select case when public.mask_public_kind(p_category, p_is_cash) is null then p_image_url end
$$;
create or replace function public.mask_public_search_text(p_search_text text, p_category text, p_is_cash boolean)
returns text language sql immutable set search_path = public as $$
    select case public.mask_public_kind(p_category, p_is_cash)
        when 'cash' then 'cash cash'
        -- Generic text only (#213): scoring against the raw category would let
        -- a guessed subtype ('government', 'campus') move the lexical score.
        when 'documents' then 'documents / ids documents / ids'
        else p_search_text
    end
$$;
revoke all on function public.mask_public_title(text, text, boolean) from public;
revoke all on function public.mask_public_image_url(text, text, boolean) from public;
revoke all on function public.mask_public_search_text(text, text, boolean) from public;

-- New rows default to 'Other' (the gated catch-all), never to the retired
-- 'General'. The column stays free text with no CHECK constraint: legacy rows
-- keep older spellings and unknown labels must still render.
alter table public.items
    alter column category set default 'Other';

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
        case public.mask_public_kind(items.category, items.is_cash)
            when 'cash' then 'Cash'
            when 'documents' then 'Documents / IDs'
            else items.category
        end as category,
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
        case public.mask_public_kind(items.category, items.is_cash)
            when 'cash' then 'Cash'
            when 'documents' then 'Documents / IDs'
            else items.category
        end as category,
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
        case public.mask_public_kind(items.category, items.is_cash)
            when 'cash' then 'Cash'
            when 'documents' then 'Documents / IDs'
            else items.category
        end as category,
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
            when lower(btrim(items.category)) in ('documents / ids', 'document/id', 'government ids & documents', 'campus ids & documents') then 'Documents / IDs'
            else items.title
        end as title,
        case public.mask_public_kind(items.category, items.is_cash)
            when 'cash' then 'Cash'
            when 'documents' then 'Documents / IDs'
            else items.category
        end as category,
        items.status,
        case when items.is_cash or items.category = 'Cash' or lower(btrim(items.category)) in ('documents / ids', 'document/id', 'government ids & documents', 'campus ids & documents') then null else items.image_url end as image_url,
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

drop function if exists public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric,
    text, text, uuid, text, vector, vector
);
drop function if exists public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric,
    text, text, uuid, text, vector, vector, text
);

create or replace function public.submit_staff_custody(
    p_office_id        text,
    p_title            text,
    p_description      text,
    p_storage_location text,
    p_image_url        text,
    p_category         text default 'Other',
    p_embedding        vector(512) default null,
    p_date_received    date default (now() at time zone 'Asia/Manila')::date,
    p_cash_amount      numeric default null,
    p_finder_name      text default null,
    p_finder_contact   text default null,
    p_found_report_id  uuid default null,
    p_ai_caption       text default null,
    p_text_embedding   vector(384) default null,
    p_image_embedding  vector(512) default null,
    p_received_by_name text default null,
    p_terms_version    text default null
)
returns table (
    ref_code text,
    item_id  uuid
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_ref_code text;
    v_item_id  uuid;
    v_category text;
    v_is_cash  boolean := false;
    v_amount   numeric(10, 2) := 0.00;
    v_received_by_name text := btrim(coalesce(p_received_by_name, ''));
    v_terms_version text := nullif(btrim(coalesce(p_terms_version, '')), '');
begin
    if p_office_id is null or btrim(p_office_id) = '' then
        raise exception 'An intake office is required.' using errcode = '22023';
    end if;
    if not exists (
        select 1 from public.offices
        where id = p_office_id and status = 'active'
    ) then
        raise exception 'Unknown or inactive office: %', p_office_id
            using errcode = '22023';
    end if;
    if p_title is null or btrim(p_title) = '' then
        raise exception 'An item title is required.' using errcode = '22023';
    end if;
    if p_description is null or btrim(p_description) = '' then
        raise exception 'A description is required.' using errcode = '22023';
    end if;
    if p_storage_location is null or btrim(p_storage_location) = '' then
        raise exception 'A storage location is required.' using errcode = '22023';
    end if;
    if p_image_url is null or btrim(p_image_url) = '' then
        raise exception 'A photo is required.' using errcode = '22023';
    end if;
    if p_date_received is null then
        raise exception 'A receipt date is required.' using errcode = '22023';
    end if;
    if p_date_received > (now() at time zone 'Asia/Manila')::date then
        raise exception 'The receipt date cannot be in the future.'
            using errcode = '22023';
    end if;
    if p_finder_contact is not null and btrim(p_finder_contact) <> ''
        and not public.is_valid_contact(p_finder_contact) then
        raise exception 'Enter a valid email address or mobile number.'
            using errcode = '22023';
    end if;
    -- US-43: the staff member working the counter is recorded by name.
    if v_received_by_name = '' then
        raise exception 'A received-by name is required.' using errcode = '22023';
    end if;
    if char_length(v_received_by_name) > 80 then
        raise exception 'The received-by name must be 80 characters or fewer.'
            using errcode = '22023';
    end if;

    if p_found_report_id is not null then
        update public.found_reports
           set status = 'converted_at_intake'
         where id = p_found_report_id
           and status = 'pending';

        if not found then
            raise exception 'That self-report is no longer pending.'
                using errcode = 'P0002';
        end if;
    end if;

    v_category := coalesce(nullif(btrim(p_category), ''), 'Other');
    if lower(v_category) = 'cash' then
        v_is_cash := true;
        v_category := 'Cash';
        v_amount := coalesce(p_cash_amount, 0.00);
        if v_amount < 0 then
            raise exception 'A cash amount cannot be negative.'
                using errcode = '22023';
        end if;
    end if;

    -- ref_code/item_id are the OUT names of the returns-table signature, so the
    -- insert returns only the id and the reference is read back by alias.
    insert into public.items (
        title, description, category, status,
        image_url, date_received,
        holding_office_id, logging_office_id,
        storage_location, embedding, text_embedding, image_embedding,
        is_cash, cash_amount, finder_name, finder_contact,
        ai_caption, received_by_name, terms_version, terms_acknowledged_at
    ) values (
        btrim(p_title),
        btrim(p_description),
        v_category,
        'held',                                   -- intake always opens as held
        btrim(p_image_url),
        p_date_received,
        p_office_id,                              -- holds it now
        p_office_id,                              -- took it in
        btrim(p_storage_location),
        p_embedding,
        p_text_embedding,
        p_image_embedding,
        v_is_cash,
        v_amount,
        nullif(btrim(coalesce(p_finder_name, '')), ''),
        nullif(btrim(coalesce(p_finder_contact, '')), ''),
        nullif(btrim(coalesce(p_ai_caption, '')), ''),
        v_received_by_name,
        v_terms_version,
        case when v_terms_version is null then null else now() end
    )
    returning id into v_item_id;

    select i.ref_code into v_ref_code from public.items i where i.id = v_item_id;

    return query select v_ref_code, v_item_id;
end;
$$;

revoke all on function public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric,
    text, text, uuid, text, vector, vector, text, text
) from public;

grant execute on function public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric,
    text, text, uuid, text, vector, vector, text, text
) to anon, authenticated;

-- US-43 (staff item page): get_item_public also returns received_by_name,
-- but only to signed-in staff; anon callers get null.
drop function if exists public.get_item_public(uuid);

create or replace function public.get_item_public (item_id_input uuid)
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
    received_by_name text
)
language sql stable
security definer
set search_path = public, pg_temp
as $$
    select
        items.id,
        items.ref_code,
        case
            when items.is_cash or items.category = 'Cash' then 'Cash'
            when lower(btrim(items.category)) in ('documents / ids', 'document/id', 'government ids & documents', 'campus ids & documents') then 'Documents / IDs'
            else items.title
        end as title,
        case public.mask_public_kind(items.category, items.is_cash)
            when 'cash' then 'Cash'
            when 'documents' then 'Documents / IDs'
            else items.category
        end as category,
        items.status,
        case when items.is_cash or items.category = 'Cash' or lower(btrim(items.category)) in ('documents / ids', 'document/id', 'government ids & documents', 'campus ids & documents') then null else items.image_url end as image_url,
        items.holding_office_id,
        offices.name as holding_office_name,
        offices.counter_hours,
        offices.address as office_address,
        items.created_at,
        -- US-43: the receiving staff member's name is staff-only. Signed-in
        -- active office staff (or the central admin) see it; anyone else
        -- gets null, so the public page never reveals it.
        case
            when coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'central_admin'
                or exists (
                    select 1 from public.offices o
                    where o.id = items.holding_office_id
                      and o.auth_user_id = auth.uid() and o.status = 'active'
                )
            then items.received_by_name
        end as received_by_name
    from public.items
    join public.offices on items.holding_office_id = offices.id
    where items.id = item_id_input
      and items.status not in ('released', 'paid_to_finder', 'resolved', 'transferred', 'disposed')
      -- [FR-011] A cash row is returned only to the central admin or to active
      -- staff of the holding office; every other caller gets zero rows, the
      -- same as a released item.
      and (
          not (items.is_cash or items.category = 'Cash')
          or coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'central_admin'
          or exists (
              select 1 from public.offices o
              where o.id = items.holding_office_id
                and o.auth_user_id = auth.uid() and o.status = 'active'
          )
      );
$$;

revoke all on function public.get_item_public(uuid) from public;
grant execute on function public.get_item_public(uuid)
    to anon, authenticated, service_role;
