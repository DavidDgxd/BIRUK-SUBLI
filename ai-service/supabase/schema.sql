-- ============================================================================
-- BIRUK SUBLI: Core Database Schema 
-- ============================================================================

-- 0. SYSTEM EXTENSIONS
-- Enables UUID primary keys and pgvector cosine distance operations
create extension if not exists "uuid-ossp";
create extension if not exists "vector";
-- Trigram similarity backs the lexical half of public search (US-22 follow-up).
create extension if not exists pg_trgm;


-- ============================================================================
-- 1. REFERENCE NUMBER SEQUENCES
-- Generates human-readable, collision-free codes for counter paper trails
-- ============================================================================
create sequence if not exists items_ref_seq start 100;
create sequence if not exists found_reports_ref_seq start 100;
create sequence if not exists lost_reports_ref_seq start 100;


-- ============================================================================
-- 2. PARTICIPATING OFFICES DIRECTORY
-- Authoritative registry of physical drop-off locations and desk credentials.
-- Connected as the primary foreign key target for all custody transfers.
-- ============================================================================
create table if not exists public.offices (
    id text primary key,                               -- Unique site key (e.g. 'UB_SECURITY', 'UB_INFO_DESK')
    name text not null,                                -- Official public-facing office name
    address text not null,                             -- Physical floor, building, and location details
    counter_hours text not null,                       -- Public operating schedule
    phone_number text not null default '(074) 442-1111',
    map_pin text,                                      -- Geospatial URI or map coordinates
    status text not null default 'active' check (status in ('active', 'suspended')),
    auth_user_id uuid references auth.users(id) on delete set null,
    created_at timestamptz default timezone('utc'::text, now()) not null
);

-- Office rows are written by the provision-office Edge Function. Drop the old
-- auth.users trigger that tried to do it too: it targeted columns this table
-- does not have (user_id, office_name), so any matching signup would fail.
drop trigger if exists on_auth_office_user_created on auth.users;
drop function if exists public.handle_new_office_user();

-- Seed the University of Baguio campus counters. The migration that introduced
-- them is supabase/migrations/20261127130000_ub_campus_offices.sql; this copy
-- keeps a fresh schema.sql at the same campus scope.
insert into public.offices (id, name, address, counter_hours, status) values
    ('UB_SECURITY', 'University of Baguio Security Office', 'University of Baguio, Gen. Luna Road, Baguio', 'Mon-Fri, 8:00 AM - 5:00 PM', 'active'),
    ('UB_INFO_DESK', 'UB Information Desk', 'University of Baguio Main Lobby, Gen. Luna Road, Baguio', 'Mon-Fri, 8:00 AM - 5:00 PM', 'active'),
    ('UB_LIBRARY', 'University of Baguio Library', 'University of Baguio Library, Gen. Luna Road, Baguio', 'Mon-Fri, 8:00 AM - 5:00 PM', 'active'),
    ('UB_STUDENT_CENTER', 'UB Student Center', 'University of Baguio Student Center, Gen. Luna Road, Baguio', 'Mon-Sat, 7:00 AM - 7:00 PM', 'active')
on conflict (id) do update set
    name = excluded.name,
    address = excluded.address,
    counter_hours = excluded.counter_hours;


-- ============================================================================
-- 2b. SEARCH SYNONYM VOCABULARY
-- Admin-editable bilingual terms for public search. The AI service reads the
-- enabled rows through search_synonyms_vocabulary() with a 60-second cache and
-- falls back to the built-in glossary in ai-service/glossary.py only when the
-- function is unreachable or unconfigured. The seed rows live in
-- supabase/migrations/20261107152116_search_synonyms.sql.
-- ============================================================================
create table if not exists public.search_synonyms (
    term text primary key,
    synonyms text[] not null check (cardinality(synonyms) > 0),
    enabled boolean not null default true,
    updated_at timestamptz not null default timezone('utc'::text, now())
);

alter table public.search_synonyms enable row level security;

revoke all on table public.search_synonyms from anon, authenticated;
grant all on table public.search_synonyms to service_role;

create or replace function public.touch_search_synonyms()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
    new.updated_at := timezone('utc'::text, now());
    return new;
end;
$$;

revoke all on function public.touch_search_synonyms()
    from public, anon, authenticated, service_role;

drop trigger if exists search_synonyms_touch on public.search_synonyms;
create trigger search_synonyms_touch
before update on public.search_synonyms
for each row execute function public.touch_search_synonyms();

-- Narrow, role-checked surface for the admin console. The table stays
-- service-role only; the UI gate is not a security boundary.
create or replace function public.list_search_synonyms()
returns table (
    term text,
    synonyms text[],
    enabled boolean,
    updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can manage search synonyms.'
            using errcode = '42501';
    end if;

    return query
        select s.term, s.synonyms, s.enabled, s.updated_at
        from public.search_synonyms s
        order by s.term;
end;
$$;

revoke all on function public.list_search_synonyms() from public, anon;
grant execute on function public.list_search_synonyms() to authenticated;

create or replace function public.upsert_search_synonym(
    p_term text,
    p_synonyms text[],
    p_enabled boolean default true
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_term text;
    v_synonyms text[];
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can manage search synonyms.'
            using errcode = '42501';
    end if;

    v_term := lower(btrim(coalesce(p_term, '')));
    if v_term = '' or length(v_term) > 64 then
        raise exception 'A search term must be 1–64 characters.'
            using errcode = '22023';
    end if;

    select array_agg(distinct btrim(value))
      into v_synonyms
      from unnest(coalesce(p_synonyms, '{}'::text[])) as value
     where btrim(value) <> ''
       and length(btrim(value)) <= 64;

    if v_synonyms is null then
        raise exception 'Add at least one English synonym.'
            using errcode = '22023';
    end if;

    insert into public.search_synonyms (term, synonyms, enabled)
    values (v_term, v_synonyms, coalesce(p_enabled, true))
    on conflict (term) do update
        set synonyms = excluded.synonyms,
            enabled = excluded.enabled;
end;
$$;

revoke all on function public.upsert_search_synonym(text, text[], boolean)
    from public, anon;
grant execute on function public.upsert_search_synonym(text, text[], boolean)
    to authenticated;

create or replace function public.delete_search_synonym(p_term text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_term text;
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can manage search synonyms.'
            using errcode = '42501';
    end if;

    v_term := lower(btrim(coalesce(p_term, '')));
    if v_term = '' then
        raise exception 'A search term is required.'
            using errcode = '22023';
    end if;

    delete from public.search_synonyms where term = v_term;
end;
$$;

revoke all on function public.delete_search_synonym(text) from public, anon;
grant execute on function public.delete_search_synonym(text) to authenticated;


-- Audit fields and change log for the vocabulary above.
-- Make the search vocabulary auditable and safer to edit.
--
-- Adds created_at/updated_by/notes, database-level constraints (the RPCs
-- normalize too, but direct service-role edits should not be able to insert a
-- mixed-case or empty term), and a change log the RPCs write on every upsert
-- and delete. The AI service only reads term/synonyms/enabled, so none of this
-- changes search behaviour.

alter table public.search_synonyms
    add column if not exists created_at timestamptz not null
        default timezone('utc'::text, now()),
    add column if not exists updated_by uuid
        references auth.users(id) on delete set null,
    add column if not exists notes text;

alter table public.search_synonyms
    drop constraint if exists search_synonyms_term_normalized,
    drop constraint if exists search_synonyms_notes_length;

alter table public.search_synonyms
    add constraint search_synonyms_term_normalized
        check (
            term = lower(btrim(term))
            and length(term) between 1 and 64
        ),
    add constraint search_synonyms_notes_length
        check (notes is null or length(notes) <= 240);

create table if not exists public.search_synonym_events (
    id bigint generated always as identity primary key,
    term text not null,
    action text not null check (action in ('upsert', 'delete')),
    actor uuid references auth.users(id) on delete set null,
    old_synonyms text[],
    new_synonyms text[],
    created_at timestamptz not null
        default timezone('utc'::text, now())
);

create index if not exists search_synonym_events_created_idx
on public.search_synonym_events (created_at desc);

alter table public.search_synonym_events enable row level security;

revoke all on table public.search_synonym_events from anon, authenticated;
grant all on table public.search_synonym_events to service_role;

drop function if exists public.list_search_synonyms();

create or replace function public.list_search_synonyms()
returns table (
    term text,
    synonyms text[],
    enabled boolean,
    notes text,
    updated_by text,
    updated_at timestamptz,
    created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can manage search synonyms.'
            using errcode = '42501';
    end if;

    return query
        select
            s.term,
            s.synonyms,
            s.enabled,
            s.notes,
            u.email::text as updated_by,
            s.updated_at,
            s.created_at
        from public.search_synonyms s
        left join auth.users u on u.id = s.updated_by
        order by s.term;
end;
$$;

revoke all on function public.list_search_synonyms() from public, anon;
grant execute on function public.list_search_synonyms() to authenticated;

drop function if exists public.upsert_search_synonym(text, text[], boolean);
drop function if exists public.upsert_search_synonym(text, text[], boolean, text);

create or replace function public.upsert_search_synonym(
    p_term text,
    p_synonyms text[],
    p_enabled boolean default true,
    p_notes text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_term text;
    v_synonyms text[];
    v_notes text;
    v_old text[];
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can manage search synonyms.'
            using errcode = '42501';
    end if;

    v_term := lower(btrim(coalesce(p_term, '')));
    if v_term = '' or length(v_term) > 64 then
        raise exception 'A search term must be 1–64 characters.'
            using errcode = '22023';
    end if;

    select array_agg(distinct btrim(value))
      into v_synonyms
      from unnest(coalesce(p_synonyms, '{}'::text[])) as value
     where btrim(value) <> ''
       and length(btrim(value)) <= 64;

    if v_synonyms is null then
        raise exception 'Add at least one English synonym.'
            using errcode = '22023';
    end if;

    v_notes := nullif(btrim(coalesce(p_notes, '')), '');
    if v_notes is not null and length(v_notes) > 240 then
        raise exception 'Keep notes under 240 characters.'
            using errcode = '22023';
    end if;

    select s.synonyms into v_old
      from public.search_synonyms s
     where s.term = v_term;

    insert into public.search_synonyms (
        term, synonyms, enabled, notes, updated_by
    ) values (
        v_term, v_synonyms, coalesce(p_enabled, true), v_notes, auth.uid()
    )
    on conflict (term) do update
        set synonyms = excluded.synonyms,
            enabled = excluded.enabled,
            notes = excluded.notes,
            updated_by = excluded.updated_by;

    insert into public.search_synonym_events (
        term, action, actor, old_synonyms, new_synonyms
    ) values (
        v_term, 'upsert', auth.uid(), v_old, v_synonyms
    );
end;
$$;

revoke all on function public.upsert_search_synonym(text, text[], boolean, text)
    from public, anon;
grant execute on function public.upsert_search_synonym(text, text[], boolean, text)
    to authenticated;

create or replace function public.delete_search_synonym(p_term text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_term text;
    v_old text[];
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can manage search synonyms.'
            using errcode = '42501';
    end if;

    v_term := lower(btrim(coalesce(p_term, '')));
    if v_term = '' then
        raise exception 'A search term is required.'
            using errcode = '22023';
    end if;

    delete from public.search_synonyms
     where term = v_term
    returning synonyms into v_old;

    if found then
        insert into public.search_synonym_events (
            term, action, actor, old_synonyms, new_synonyms
        ) values (
            v_term, 'delete', auth.uid(), v_old, null
        );
    end if;
end;
$$;

revoke all on function public.delete_search_synonym(text) from public, anon;
grant execute on function public.delete_search_synonym(text) to authenticated;


-- ----------------------------------------------------------------------------
-- supabase/migrations/20261111105436_synonym_vocabulary.sql
-- Read-only vocabulary for the AI service (anon key), write-time normalization,
-- and the corrected seed term. The table is authoritative while readable.
-- ----------------------------------------------------------------------------
create or replace function public.search_synonyms_vocabulary()
returns table (
    term text,
    synonyms text[]
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select s.term, s.synonyms
    from public.search_synonyms s
    where s.enabled
    order by s.term;
$$;

revoke all on function public.search_synonyms_vocabulary() from public;
grant execute on function public.search_synonyms_vocabulary()
    to anon, authenticated, service_role;

create or replace function public.normalize_search_synonyms()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
    new.synonyms := (
        select array_agg(value order by first_seen)
        from (
            select
                lower(btrim(value)) as value,
                min(ord) as first_seen
            from unnest(new.synonyms)
                with ordinality as entry(value, ord)
            where btrim(value) <> ''
            group by lower(btrim(value))
        ) normalized
    );
    return new;
end;
$$;

revoke all on function public.normalize_search_synonyms()
    from public, anon, authenticated, service_role;

drop trigger if exists search_synonyms_normalize on public.search_synonyms;
create trigger search_synonyms_normalize
before insert or update of synonyms on public.search_synonyms
for each row execute function public.normalize_search_synonyms();

update public.search_synonyms s
set synonyms = normalized.synonyms
from (
    select
        term,
        array_agg(value order by first_seen) as synonyms
    from (
        select
            term,
            lower(btrim(value)) as value,
            min(ord) as first_seen
        from public.search_synonyms,
            unnest(synonyms) with ordinality as entry(value, ord)
        where btrim(value) <> ''
        group by term, lower(btrim(value))
    ) normalized_by_term
    group by term
) normalized
where s.term = normalized.term
  and s.synonyms is distinct from normalized.synonyms;

update public.search_synonyms
set term = 'eskwelahan'
where term = 'eskwelaham'
  and not exists (
      select 1
      from public.search_synonyms existing
      where existing.term = 'eskwelahan'
  );

delete from public.search_synonyms where term = 'eskwelaham';

create or replace function public.upsert_search_synonym(
    p_term text,
    p_synonyms text[],
    p_enabled boolean default true,
    p_notes text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_term text;
    v_synonyms text[];
    v_notes text;
    v_old text[];
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can manage search synonyms.'
            using errcode = '42501';
    end if;

    v_term := lower(btrim(coalesce(p_term, '')));
    if v_term = '' or length(v_term) > 64 then
        raise exception 'A search term must be 1–64 characters.'
            using errcode = '22023';
    end if;

    select array_agg(value order by first_seen)
      into v_synonyms
      from (
          select
              lower(btrim(value)) as value,
              min(ord) as first_seen
          from unnest(coalesce(p_synonyms, '{}'::text[]))
              with ordinality as entry(value, ord)
          where btrim(value) <> ''
            and length(btrim(value)) <= 64
          group by lower(btrim(value))
      ) normalized;

    if v_synonyms is null then
        raise exception 'Add at least one English synonym.'
            using errcode = '22023';
    end if;

    v_notes := nullif(btrim(coalesce(p_notes, '')), '');
    if v_notes is not null and length(v_notes) > 240 then
        raise exception 'Keep notes under 240 characters.'
            using errcode = '22023';
    end if;

    select s.synonyms into v_old
      from public.search_synonyms s
     where s.term = v_term;

    insert into public.search_synonyms (
        term, synonyms, enabled, notes, updated_by
    ) values (
        v_term, v_synonyms, coalesce(p_enabled, true), v_notes, auth.uid()
    )
    on conflict (term) do update
        set synonyms = excluded.synonyms,
            enabled = excluded.enabled,
            notes = excluded.notes,
            updated_by = excluded.updated_by;

    insert into public.search_synonym_events (
        term, action, actor, old_synonyms, new_synonyms
    ) values (
        v_term, 'upsert', auth.uid(), v_old, v_synonyms
    );
end;
$$;

revoke all on function public.upsert_search_synonym(text, text[], boolean, text)
    from public, anon;
grant execute on function public.upsert_search_synonym(text, text[], boolean, text)
    to authenticated;


-- ============================================================================
-- 3. FOUND ITEMS INVENTORY & CUSTODY LOGBOOK
-- Central ledger of all physical property officially received at a city counter.
-- Uses single-table inheritance for cash attributes and counter-release auditing.
-- ============================================================================
create table if not exists public.items (
    id uuid primary key default gen_random_uuid(),
    ref_code text unique not null default ('BS-' || lpad(nextval('items_ref_seq')::text, 4, '0')),
    title text not null,
    -- Staff-only verification notes: marks, serial numbers, contents, condition.
    -- Never returned by match_items — the public sees the title + category only,
    -- so a claimant cannot read the marks and use them to pass the desk check.
    description text not null,
    -- Free-text classification. The canonical list lives in
    -- web/src/lib/categories.js and includes 'Food & Perishables'. There is no
    -- CHECK constraint: legacy rows keep older spellings and unknown labels.
    category text not null default 'Other',
    status text not null default 'held' check (
        -- 'held': in municipal custody and searchable
        -- 'released': returned to owner in person
        -- 'paid_to_finder': six-month cash reward paid to the finder (US-34)
        -- 'transferred': endorsed out of network (e.g., forwarded to PNP)
        -- 'disposed': resolved / destroyed per city regulations
        status in ('held', 'released', 'paid_to_finder', 'transferred', 'disposed')
    ),
    image_url text,
    date_received date not null default current_date,

    -- Physical slot the item sits in at the holding counter (e.g. "Locker 2,
    -- Bin B"). Staff-internal: deliberately not returned by match_items.
    storage_location text,

    -- Multi-Office Custody Relationships:
    -- holding_office_id represents where the item is physically stored right now.
    -- logging_office_id records the original intake location for tracking history.
    holding_office_id text not null references public.offices(id) on delete restrict,
    logging_office_id text not null references public.offices(id) on delete restrict,

    -- Vector Search & Vision Captioning:
    -- 512-dimension dense vector produced by the local CLIP embedding microservice.
    embedding vector(512),
    ai_caption text,

    -- Public-safe lexical text for the hybrid search. Built only from fields a
    -- visitor can already infer (title, category, photo caption). `description`
    -- holds staff verification marks and is deliberately excluded: letting it
    -- affect ranking would leak the counter check.
    search_text text generated always as (
        lower(
            coalesce(title, '') || ' ' ||
            coalesce(category, '') || ' ' ||
            coalesce(ai_caption, '')
        )
    ) stored,

    -- Two-tower public search (US-22 follow-up): text and photo signals are
    -- stored separately so they are never averaged into one diluted vector.
    -- text_embedding is BGE-M3 over title + category + caption only; the staff
    -- description is deliberately excluded here too.
    text_embedding vector(384),
    image_embedding vector(512),

    -- Currency Retention Attributes (Civil Code Art. 720 Compliance):
    -- Cash is kept discreet; monetary figures are excluded from announcements.
    is_cash boolean default false not null,
    cash_amount numeric(10, 2) default 0.00,
    -- US-46: derived from the counted amount instead of being set by hand, so
    -- the flag cannot drift from the record. Only staff read paths select it.
    is_high_value_cash boolean generated always as (
        category = 'Cash'
        and cash_amount is not null
        and cash_amount >= 1000
    ) stored,
    reward_date date,                                  -- Evaluated via trigger: date_received + 6 months
    finder_name text,                                  -- Mandatory for cash to fulfill the reward claim
    finder_contact text,
    finder_address text,

    -- US-43: the counter staff member who received the item, by name. The
    -- office login is shared, so this is the only per-person trace until
    -- individual sign-in (#190). Null on rows recorded before US-43.
    received_by_name text,

    -- US-27: a cash row must identify who handed it in and how to reach them.
    -- The RPC normalises blank values to null, so this catches a direct insert.
    constraint items_cash_finder_required check (
        not is_cash
        or (
            nullif(btrim(finder_name), '') is not null
            and nullif(btrim(finder_contact), '') is not null
        )
    ),

    -- US-46: new and corrected cash rows must carry a counted amount. Legacy
    -- rows with a null amount stay valid and are fixed through the counter RPC.
    constraint items_cash_amount_positive check (
        not is_cash or cash_amount is null or cash_amount > 0
    ),

    -- In-Person Counter Release Verification:
    -- Retains traceability without storing sensitive identity document images.
    releasing_office_id text references public.offices(id) on delete restrict,
    claimant_name text,                                -- Name verified against government-issued ID
    claimant_id_ref text,                              -- ID Type + last 4 characters only (e.g. 'UMID-4921')
    release_notes text,                                -- Custody exceptions (e.g., authorization letters)
    released_at timestamptz,
    released_by_name text,                             -- US-43: staff member who released it

    -- US-34: cash reward paid to the finder after six months (Civil Code
    -- Art. 719). finder_payout_amount is the full held cash, with no share or
    -- deduction. Only the last four ID digits are ever stored.
    finder_payout_name text,
    finder_payout_id_type text,
    finder_payout_id_last4 text,
    finder_payout_receipt_no text,
    finder_payout_amount numeric(10, 2),
    finder_payout_by text references public.offices(id) on delete restrict,
    finder_payout_at timestamptz,
    finder_payout_by_name text,                        -- US-43: staff member who paid it out

    -- US-34: the owner claimed past-due cash before the finder was paid
    -- (Civil Code Art. 720). The pending payout is cancelled and the owner's
    -- one-tenth finder reward is recorded here.
    pending_payout_cancelled_at timestamptz,
    pending_payout_cancelled_by text references public.offices(id) on delete restrict,
    pending_payout_cancel_reason text,
    one_tenth_reward_amount numeric(10, 2),
    one_tenth_reward_receipt_no text,
    constraint items_finder_payout_id_last4_check
        check (finder_payout_id_last4 ~ '^[0-9]{4}$'),

    -- #197: the terms version accepted at intake. Both are null for older rows.
    terms_version text,
    terms_acknowledged_at timestamptz,
    constraint items_terms_acknowledged_together
        check ((terms_version is null) = (terms_acknowledged_at is null)),

    created_at timestamptz default timezone('utc'::text, now()) not null,
    updated_at timestamptz default timezone('utc'::text, now()) not null
);

-- Fast indexing for vector similarity and multi-office filtering
create index if not exists items_embedding_hnsw_idx 
on public.items using hnsw (embedding vector_cosine_ops);

create index if not exists items_search_text_trgm_idx
on public.items using gin (search_text gin_trgm_ops);

create index if not exists items_text_embedding_hnsw_idx
on public.items using hnsw (text_embedding vector_cosine_ops);

create index if not exists items_image_embedding_hnsw_idx
on public.items using hnsw (image_embedding vector_cosine_ops);

create index if not exists items_status_idx on public.items (status);
create index if not exists items_holding_office_idx on public.items (holding_office_id);
create index if not exists items_date_received_idx on public.items (date_received);

-- Public search only reads live custody (match_items and get_item_public).
-- This smaller partial index keeps terminal rows out of the office-filter path
-- and gives the release audit a narrow lookup for the holding desk.
create index if not exists items_held_holding_office_idx
on public.items (holding_office_id)
where status = 'held';

-- Trigger: Automatically enforces the 6-month holding deadline on cash deposits
create or replace function public.calculate_cash_reward_date()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
begin
    -- US-27: always derive the reward date from date_received. Recomputing on
    -- update keeps it correct when the counter corrects the receipt date, and
    -- non-cash rows never carry a cash-only date.
    if new.is_cash = true then
        new.reward_date := new.date_received + interval '6 months';
    else
        new.reward_date := null;
    end if;
    return new;
end;
$$;

revoke all on function public.calculate_cash_reward_date()
    from public, anon, authenticated, service_role;

drop trigger if exists trigger_cash_reward_date on public.items;
create trigger trigger_cash_reward_date
before insert or update on public.items
for each row execute function public.calculate_cash_reward_date();


-- ============================================================================
-- 4. PUBLIC FOUND-ITEM SELF-REPORTS
-- Staging table for items reported by finders prior to physical drop-off.
-- Connected to the staff intake workflow to pre-fill logs on handover.
-- ============================================================================
create table if not exists public.found_reports (
    id uuid primary key default gen_random_uuid(),
    ref_code text unique not null default ('FR-' || lpad(nextval('found_reports_ref_seq')::text, 4, '0')),
    image_url text not null,
    short_note text not null,
    found_location text not null,
    found_date date not null,
    finder_contact text,                               -- Optional citizen phone or email
    embedding vector(512),                             -- Optional note/location/photo vector for reverse matching
    status text not null default 'pending' check (
        status in ('pending', 'converted_at_intake', 'no_show')
    ),
    created_at timestamptz default timezone('utc'::text, now()) not null
);

create index if not exists found_reports_embedding_hnsw_idx
on public.found_reports using hnsw (embedding vector_cosine_ops);

create index if not exists found_reports_status_idx on public.found_reports (status);


-- ============================================================================
-- 5. CITIZEN LOST-ITEM REPORTS & REVERSE MATCHING
-- Inverted search registry storing missing item descriptions as vectors.
-- Allows new intake records to actively match against past citizen inquiries.
-- ============================================================================
create table if not exists public.lost_reports (
    id uuid primary key default gen_random_uuid(),
    ref_code text unique not null default ('LR-' || lpad(nextval('lost_reports_ref_seq')::text, 4, '0')),
    description text not null,
    image_url text,                                    -- Optional citizen-provided photo
    area_route text not null,                          -- General area where item went missing
    date_lost date not null,
    time_lost time,                                    -- Issue 188: optional time of day
    contact_info text,                                 -- Staff-visible contact for notification
    embedding vector(512) not null,                    -- Pre-calculated vector for background matching
    -- Issue #151: per-modality reverse-match vectors, mirroring items. Text is
    -- BGE (384) over the description; image is CLIP (512) when a photo was
    -- supplied. The legacy combined vector stays for older clients.
    text_embedding vector(384),
    image_embedding vector(512),
    status text not null default 'open' check (
        status in ('open', 'resolved', 'closed_by_user', 'closed')
    ),
    -- Closure is staff-only (issue #193): there is no public close_key. A
    -- citizen closes a report by quoting the ref_code to a counter. 'self' is
    -- kept only so pre-#193 rows retain their original attribution.
    closed_at timestamptz,
    closed_by text check (closed_by is null or closed_by in ('self', 'staff')),
    -- US-44: why staff closed the report. A self-close records none of these.
    close_reason text check (
        close_reason is null
        or close_reason in ('claimed', 'invalid', 'duplicate', 'other')
    ),
    close_note text check (
        close_note is null
        or char_length(btrim(close_note)) between 1 and 280
    ),
    created_at timestamptz default timezone('utc'::text, now()) not null
);

create index if not exists lost_reports_embedding_hnsw_idx 
on public.lost_reports using hnsw (embedding vector_cosine_ops);

create index if not exists lost_reports_status_idx on public.lost_reports (status);

create index if not exists lost_reports_closed_at_idx
on public.lost_reports (closed_at)
where closed_at is not null;

-- US-44: the counter queue reads only open rows, newest first.
create index if not exists lost_reports_open_created_idx
on public.lost_reports (created_at desc)
where status = 'open';

-- Junction table tracking false or dismissed pairings
-- Connects items to lost_reports, ensuring staff do not re-evaluate ignored alerts.
create table if not exists public.dismissed_matches (
    id uuid primary key default gen_random_uuid(),
    item_id uuid not null references public.items(id) on delete cascade,
    lost_report_id uuid not null references public.lost_reports(id) on delete cascade,
    dismissed_at timestamptz default timezone('utc'::text, now()) not null,
    unique(item_id, lost_report_id)
);


-- ============================================================================
-- 5b. ZERO-NORM EMBEDDING GUARDS (#152)
-- A zero vector makes every cosine NaN, and NaN passes every floor. The
-- migration is supabase/migrations/20261129160000_reject_zero_norm_embeddings.sql.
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
revoke all on function public.cosine_similarity_or_null(vector, vector)
    from public, anon, authenticated, service_role;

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
    if tg_table_name in ('items', 'lost_reports') then
        if (new.text_embedding is not null and vector_norm(new.text_embedding) = 0)
           or (new.image_embedding is not null and vector_norm(new.image_embedding) = 0) then
            raise exception 'A zero-length embedding cannot be stored on %.', tg_table_name
                using errcode = '22023';
        end if;
    end if;
    return new;
end;
$$;
revoke all on function public.reject_zero_norm_embeddings()
    from public, anon, authenticated, service_role;

drop trigger if exists items_reject_zero_norm_embeddings on public.items;
create trigger items_reject_zero_norm_embeddings
    before insert or update of embedding, text_embedding, image_embedding
    on public.items
    for each row execute function public.reject_zero_norm_embeddings();

drop trigger if exists lost_reports_reject_zero_norm_embeddings on public.lost_reports;
create trigger lost_reports_reject_zero_norm_embeddings
    before insert or update of embedding, text_embedding, image_embedding
    on public.lost_reports
    for each row execute function public.reject_zero_norm_embeddings();

drop trigger if exists found_reports_reject_zero_norm_embeddings on public.found_reports;
create trigger found_reports_reject_zero_norm_embeddings
    before insert or update of embedding
    on public.found_reports
    for each row execute function public.reject_zero_norm_embeddings();


-- ============================================================================
-- 6. RPC: CITIZEN VECTOR SEARCH
-- Computes cosine similarity between a user query vector and live inventory.
-- Joins with offices to provide physical counter details and supports metadata
-- filters. Released and resolved items keep their embeddings but are never
-- eligible for matching (US-15).
--
-- This original shape stays in place for clients that have not deployed the
-- hybrid search yet. `match_items_hybrid` below is the text-query path.
--
-- SECURITY DEFINER + public-safe projection: this is the ONLY way an anonymous
-- caller reaches `items`. description (the staff verification notes),
-- storage_location, cash and claimant fields are deliberately not returned — if
-- a would-be claimant can read the marks, they can pass the counter check. Anon
-- has no table-level SELECT on items at all (see section 12).
-- ============================================================================
-- Dropped first because removing `description` changes the return type, which
-- `create or replace` refuses to alter. Safe to re-run: absent on a fresh DB.
drop function if exists public.match_items(vector, double precision, integer, text, date);
drop function if exists public.match_items(vector, double precision, integer, text, date, date);

-- ============================================================================
-- 6.0. SEARCH QUERY TOKENIZER
--
-- Defined here, before match_items, because a SQL function body is checked
-- when the function is created. match_items calls search_tokens, so leaving the
-- tokenizer in section 6a made the first load of a fresh database fail.
-- ============================================================================
-- Splits a query into content tokens. Function words are dropped so a token
-- that does appear in a title is not diluted by "the", "with", "na" or "mga".
drop function if exists public.search_tokens(text);

create or replace function public.search_tokens (q text)
returns text[]
language sql
immutable
set search_path = public, pg_temp
as $$
    select coalesce(array_agg(distinct token), '{}'::text[])
    from unnest(
        regexp_split_to_array(lower(coalesce(q, '')), '[^[:alnum:]]+')
    ) as token
    where
        length(token) >= 3
        and token not in (
            'the', 'and', 'for', 'with', 'my', 'our', 'your', 'from',
            'this', 'that', 'was', 'has', 'have', 'ang', 'mga', 'na',
            'ng', 'sa', 'si', 'ni', 'ko', 'mo', 'ka', 'ako', 'ikaw',
            'siya', 'ito', 'iyan', 'yung', 'may', 'meron', 'wala',
            'at', 'para', 'dahil'
        );
$$;

revoke all on function public.search_tokens(text)
    from public, anon, authenticated, service_role;

-- Shared masking helpers so every public RPC uses one definition of the rule.
-- mask_public_kind is the single predicate for which rows are masked: 'cash',
-- 'documents', or null for an unmasked row. The other helpers build on it so
-- the Cash and Documents / IDs rule cannot drift between them.
create or replace function public.mask_public_kind (
    p_category text, p_is_cash boolean
) returns text
language sql immutable
set search_path = public
as $$
    select case
        when coalesce(p_is_cash, false) or p_category = 'Cash' then 'cash'
        when lower(btrim(coalesce(p_category, ''))) in ('documents / ids', 'document/id', 'government ids & documents', 'campus ids & documents') then 'documents'
    end
$$;

revoke all on function public.mask_public_kind(text, boolean)
    from public, anon, authenticated, service_role;

create or replace function public.mask_public_title (
    p_title text, p_category text, p_is_cash boolean
) returns text
language sql immutable
set search_path = public
as $$
    select case public.mask_public_kind(p_category, p_is_cash)
        when 'cash' then 'Cash'
        when 'documents' then 'Documents / IDs'
        else p_title
    end
$$;

create or replace function public.mask_public_image_url (
    p_image_url text, p_category text, p_is_cash boolean
) returns text
language sql immutable
set search_path = public
as $$
    select case
        when public.mask_public_kind(p_category, p_is_cash) is null then p_image_url
    end
$$;

revoke all on function public.mask_public_title(text, text, boolean)
    from public, anon, authenticated, service_role;
revoke all on function public.mask_public_image_url(text, text, boolean)
    from public, anon, authenticated, service_role;

-- Public-safe lexical text for the search RPCs (#128). Masked rows are scored
-- against their masked title and public category only, so lexical_score and
-- score cannot confirm a guessed amount or owner's name hidden in the raw
-- title or caption. Queries such as "cash" or "documents" still get a keyword
-- boost.
create or replace function public.mask_public_search_text (
    p_search_text text, p_category text, p_is_cash boolean
) returns text
language sql immutable
set search_path = public
as $$
    select case public.mask_public_kind(p_category, p_is_cash)
        when 'cash' then 'cash cash'
        when 'documents' then 'documents / ids documents / ids'
        else p_search_text
    end
$$;

revoke all on function public.mask_public_search_text(text, text, boolean)
    from public, anon, authenticated, service_role;

-- Issue #130: masked rows report a fixed neutral vector score (the 0.55 public
-- floor) and no image similarity, so returned scores cannot confirm hidden text.
create or replace function public.mask_public_similarity (
    p_similarity float, p_category text, p_is_cash boolean
) returns float language sql immutable set search_path = public as $$
    select case when public.mask_public_kind(p_category, p_is_cash) is null then p_similarity else 0.55 end
$$;

revoke all on function public.mask_public_similarity(float, text, boolean)
    from public, anon, authenticated, service_role;

create or replace function public.mask_public_image_similarity (
    p_similarity float, p_category text, p_is_cash boolean
) returns float language sql immutable set search_path = public as $$
    select case when public.mask_public_kind(p_category, p_is_cash) is null then p_similarity end
$$;

revoke all on function public.mask_public_image_similarity(float, text, boolean)
    from public, anon, authenticated, service_role;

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


-- ============================================================================
-- 6a. RPC: CITIZEN HYBRID SEARCH (US-22 follow-up)
-- Blends the cosine similarity above with a lexical match over `search_text`,
-- which only contains public-safe fields (title, category, photo caption), and
-- over the masked title and category for Cash and Documents / IDs rows. The
-- AI service appends English synonyms for Filipino queries, so the same call
-- serves both languages without a translator on the critical path.
--
-- The name is distinct on purpose: PostgREST cannot choose between two
-- overloads that share the same named arguments, so the original match_items
-- stays untouched for older clients.
-- ============================================================================
drop function if exists public.match_items_hybrid(
    vector, double precision, integer, text, date, date, text
);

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


-- ============================================================================
-- 6a-2. RPC: TWO-TOWER HYBRID SEARCH (US-22 follow-up)
-- Text queries use the BGE-M3 text_embedding, photo queries use the CLIP
-- image_embedding, and a query with both fuses them. The lexical match and the
-- glossary expansion from 6a stay in place. A single function keeps one safe
-- projection to audit.
-- ============================================================================
drop function if exists public.match_items_two_tower(
    vector, vector, double precision, integer, text, date, date, text
);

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

-- 6a. RPC: PUBLIC BROWSE (US-32) - same redaction as get_item_public.
drop function if exists public.list_public_items(integer, integer, text, date, date);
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

-- ============================================================================
-- 6b. RPC: PUBLIC ITEM DETAIL (US-18)
-- One held item, by id, for the standalone detail page at /items/:id.
--
-- This is the second and last route by which an anonymous caller reaches
-- `items`. It returns exactly match_items' projection minus `similarity` — the
-- two public read surfaces are kept identical on purpose, so there is one short
-- column list to audit rather than two that can drift apart. description,
-- storage_location, cash and claimant fields stay out for the reason in
-- section 12: a claimant who can read the marks can pass the counter check.
--
-- The status filter matches match_items too. A released, resolved, transferred
-- or disposed item is not a live result, and it must not be readable by link
-- either — otherwise the page would outlive the search that hides it.
--
-- Idempotent: `drop` first so a changed return type can be re-applied, the same
-- reason match_items drops before it recreates.
-- ============================================================================
drop function if exists public.get_item_public(uuid);

-- US-43 adds received_by_name to the projection (staff callers only), so
-- the OUT list changes and the old signature is dropped first. Issue #256
-- adds a cash gate to row selection: a cash row is returned only to the
-- central admin or to active staff of the holding office; everyone else gets
-- zero rows, like a released item. The RPC contract is unchanged.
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


-- ============================================================================
-- 7. RPC: REVERSE MATCHING ENGINE
-- Compares a newly logged item against open citizen lost-reports. The caller
-- passes the item id and never a vector: the item's stored embedding is read
-- here, so the endpoint is SECURITY DEFINER and granted to authenticated only.
-- Excludes previously reviewed or dismissed candidate pairings, and items that
-- have left custody (US-16, same exclusion list as US-15).
-- ============================================================================
-- The old vector-parameter signature returned contact_info and was callable by
-- anon; it is dropped rather than replaced. Supabase grants EXECUTE on new
-- public functions to `anon` by default, so `anon` is revoked explicitly
-- alongside `public` on both new RPCs.
drop function if exists public.match_lost_reports(
    uuid, vector, double precision, integer
);

create or replace function public.match_lost_reports (
    item_id         uuid,
    match_threshold float default null,
    match_count     int   default 5
)
returns table (
    lost_report_id uuid,
    ref_code       text,
    description    text,
    image_url      text,
    area_route     text,
    date_lost      date,
    contact_info   text,
    similarity     float
)
language sql stable
security definer
set search_path = public, pg_temp
as $$
    with candidates as (
        select
            lr.id as lost_report_id,
            lr.ref_code,
            lr.description,
            lr.image_url,
            lr.area_route,
            lr.date_lost,
            lr.contact_info,
            public.cosine_similarity_or_null(
                items.text_embedding, lr.text_embedding
            ) as text_similarity,
            public.cosine_similarity_or_null(
                items.image_embedding, lr.image_embedding
            ) as image_similarity
        from public.items
        cross join public.lost_reports lr
        where items.id = item_id
          -- An item that has left custody is no longer a match target. Empty
          -- result, never an error. A paid-out cash reward is as terminal as a
          -- release (US-34).
          and items.status not in ('released', 'paid_to_finder', 'resolved', 'transferred', 'disposed')
          and lr.status = 'open'
          and lr.closed_at is null
          and not exists (
              select 1 from public.dismissed_matches dm
              where dm.item_id = items.id and dm.lost_report_id = lr.id
          )
    ),
    scored as (
        select
            candidates.*,
            greatest(text_similarity, image_similarity) as similarity
        from candidates
    )
    select
        lost_report_id,
        ref_code,
        description,
        image_url,
        area_route,
        date_lost,
        contact_info,
        similarity
    from scored
    -- The search side's calibrated floors. Text and image towers are not on the
    -- same scale, so each modality clears its own floor; a row qualifies on
    -- either signal. Both null (no comparable vector) fails the comparison.
    where (text_similarity >= 0.75 or image_similarity >= 0.82)
      -- A caller may raise the bar on the winning score; null leaves the
      -- calibrated per-modality floors in charge.
      and similarity >= coalesce(match_threshold, 0)
    order by similarity desc
    -- Clamp server-side: a null or oversized match_count cannot widen the
    -- result past the intended 1..25 contact rows.
    limit least(greatest(coalesce(match_count, 5), 1), 25);
$$;

revoke all on function public.match_lost_reports(uuid, double precision, integer)
    from public, anon;
grant execute on function public.match_lost_reports(uuid, double precision, integer)
    to authenticated;


-- Dismissal RPC: persists the (item, lost report) pair the staffer reviewed.
-- The table's unique pair makes a repeat dismissal harmless; an unknown id
-- fails on the foreign key so a fictional pairing is never recorded.
create or replace function public.dismiss_lost_report_match(
    p_item_id        uuid,
    p_lost_report_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    insert into public.dismissed_matches (item_id, lost_report_id)
    values (p_item_id, p_lost_report_id)
    on conflict (item_id, lost_report_id) do nothing;
end;
$$;

revoke all on function public.dismiss_lost_report_match(uuid, uuid)
    from public, anon;
grant execute on function public.dismiss_lost_report_match(uuid, uuid)
    to authenticated;


-- ============================================================================
-- 8. RPC: COUNTER RELEASE AUDIT
-- Atomic operation executed when a claimant presents valid ID at the desk.
-- Updates item status to 'released', withdrawing it immediately from public search.
-- US-34: an owner claim past the six-month reward date also cancels the pending
-- finder payout and records the Art. 720 one-tenth reward (p_cancel_reason and
-- p_one_tenth_reward_receipt_no). A paid-out item can no longer go to an owner.
-- ============================================================================
-- The parameter list changed in US-34, so the five-argument signature is
-- dropped before the replacement is created. Leaving both in place makes every
-- PostgREST call ambiguous, and re-applying this file must stay idempotent.
drop function if exists public.release_item_at_counter(uuid, text, text, text, text);
-- US-43 adds p_released_by_name, dropping the seven-argument signature first.
drop function if exists public.release_item_at_counter(uuid, text, text, text, text, text, text);
-- US-46 adds p_high_value_acknowledged, dropping the eight-argument signature.
drop function if exists public.release_item_at_counter(uuid, text, text, text, text, text, text, text);

create or replace function public.release_item_at_counter(
    p_item_id uuid,
    p_releasing_office_id text,
    p_claimant_name text,
    p_claimant_id_ref text,
    p_release_notes text default null,
    p_cancel_reason text default null,
    p_one_tenth_reward_receipt_no text default null,
    p_released_by_name text default null,
    p_high_value_acknowledged boolean default false
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_office_id text;
    v_holding_office_id text;
    v_status text;
    v_is_cash boolean;
    v_cash_amount numeric(10, 2);
    v_reward_date date;
    v_is_high_value boolean;
    v_today date := (now() at time zone 'Asia/Manila')::date;
    v_past_due boolean;
    v_claimant_name text := btrim(coalesce(p_claimant_name, ''));
    v_claimant_id_ref text := btrim(coalesce(p_claimant_id_ref, ''));
    v_release_notes text := nullif(btrim(coalesce(p_release_notes, '')), '');
    v_cancel_reason text := nullif(btrim(coalesce(p_cancel_reason, '')), '');
    v_one_tenth_receipt text :=
        nullif(btrim(coalesce(p_one_tenth_reward_receipt_no, '')), '');
    v_released_by_name text := btrim(coalesce(p_released_by_name, ''));
begin
    -- The counter record is the trace of who collected the item. Both halves
    -- are required so a release can never be filed without an identity check.
    if v_claimant_name = '' then
        raise exception 'A claimant name is required.'
            using errcode = '22023';
    end if;
    if v_claimant_id_ref = '' then
        raise exception 'An ID reference is required.'
            using errcode = '22023';
    end if;
    -- US-43: the staff member working the counter is recorded by name.
    if v_released_by_name = '' then
        raise exception 'A released-by name is required.'
            using errcode = '22023';
    end if;
    if char_length(v_released_by_name) > 80 then
        raise exception 'The released-by name must be 80 characters or fewer.'
            using errcode = '22023';
    end if;

    -- Only the signed-in office holding the item may release it.
    select id into v_office_id
    from public.offices
    where auth_user_id = auth.uid() and status = 'active';

    if v_office_id is null or v_office_id is distinct from p_releasing_office_id then
        raise exception 'Only the signed-in office can release its items.'
            using errcode = '42501';
    end if;

    -- Lock the custody row before deciding. A second officer cannot release the
    -- same item concurrently, and a transfer cannot move it out from under the
    -- release between this check and the update.
    select holding_office_id, status, is_cash, cash_amount, reward_date,
           is_high_value_cash
      into v_holding_office_id, v_status, v_is_cash, v_cash_amount, v_reward_date,
           v_is_high_value
    from public.items
    where id = p_item_id
    for update;

    if not found or v_holding_office_id is distinct from v_office_id then
        raise exception 'Item % is not held by this office.', p_item_id
            using errcode = '42501';
    end if;

    -- Once the reward has gone to the finder there is nothing left to hand
    -- the owner; the payout receipt is the authoritative record.
    if v_status = 'paid_to_finder' then
        raise exception 'The finder reward for item % has already been paid out; it cannot be released to the owner.', p_item_id
            using errcode = '55000';
    end if;

    -- A duplicate confirmation is not a second release: the first claimant and
    -- timestamp stay authoritative instead of being overwritten.
    if v_status <> 'held' then
        raise exception 'Item % has already been released or is no longer held.', p_item_id
            using errcode = '55000';
    end if;

    -- US-46: high-value cash only leaves the counter once the officer confirms
    -- the claimant correctly stated the amount and the bills or coins. This
    -- check also protects a direct RPC call that skips the web form.
    if coalesce(v_is_high_value, false)
        and not coalesce(p_high_value_acknowledged, false) then
        raise exception 'Confirm the claimant correctly stated the amount and the bills or coins.'
            using errcode = '22023';
    end if;

    -- Past the six-month reward date, unclaimed cash owes the finder the Art.
    -- 720 one-tenth reward, and the payout that was waiting is now cancelled.
    v_past_due := v_is_cash is true
        and coalesce(v_cash_amount, 0) > 0
        and v_reward_date is not null
        and v_reward_date <= v_today;

    if v_past_due and v_cancel_reason is null then
        raise exception 'A reason for cancelling the pending finder payout is required.'
            using errcode = '22023';
    end if;
    if v_past_due and v_one_tenth_receipt is null then
        raise exception 'A receipt number for the 1/10th finder reward is required.'
            using errcode = '22023';
    end if;

    update public.items
    set
        status = 'released',
        releasing_office_id = v_office_id,
        claimant_name = v_claimant_name,
        claimant_id_ref = v_claimant_id_ref,
        release_notes = v_release_notes,
        released_at = timezone('utc'::text, now()),
        released_by_name = v_released_by_name,
        -- Art. 720: cancel the pending payout and record the one-tenth reward
        -- the owner handed the finder. Left null for ordinary releases.
        pending_payout_cancelled_at = case
            when v_past_due then timezone('utc'::text, now())
        end,
        pending_payout_cancelled_by = case
            when v_past_due then v_office_id
        end,
        pending_payout_cancel_reason = case
            when v_past_due then v_cancel_reason
        end,
        one_tenth_reward_amount = case
            when v_past_due then round(v_cash_amount * 0.10, 2)
        end,
        one_tenth_reward_receipt_no = case
            when v_past_due then v_one_tenth_receipt
        end,
        updated_at = timezone('utc'::text, now())
    where id = p_item_id
      and holding_office_id = v_office_id
      and status = 'held';

    if not found then
        raise exception 'Item % could not be released.', p_item_id
            using errcode = '55000';
    end if;
end;
$$;

revoke all on function public.release_item_at_counter(
    uuid, text, text, text, text, text, text, text, boolean
) from public, anon;
grant execute on function public.release_item_at_counter(
    uuid, text, text, text, text, text, text, text, boolean
) to authenticated;


-- ============================================================================
-- 8b. RPC: RELEASE CASH REWARD TO THE FINDER (US-34)
-- After six months in custody the finder collects the whole amount held
-- (Civil Code Art. 719). The row moves to 'paid_to_finder', a terminal status
-- separate from 'released', so public search, the held list and the US-28
-- reminders all drop it. The full amount is recorded; no share is deducted.
-- ============================================================================
-- US-43 adds p_paid_out_by_name, dropping the five-argument signature first.
drop function if exists public.release_cash_reward_to_finder(uuid, text, text, text, text);

create or replace function public.release_cash_reward_to_finder(
    p_item_id uuid,
    p_finder_name text,
    p_id_type text,
    p_id_last4 text,
    p_receipt_number text,
    p_paid_out_by_name text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_office_id text;
    v_holding_office_id text;
    v_status text;
    v_is_cash boolean;
    v_cash_amount numeric(10, 2);
    v_reward_date date;
    v_today date := (now() at time zone 'Asia/Manila')::date;
    v_finder_name text := btrim(coalesce(p_finder_name, ''));
    v_id_type text := btrim(coalesce(p_id_type, ''));
    v_id_last4 text := btrim(coalesce(p_id_last4, ''));
    v_receipt_no text := btrim(coalesce(p_receipt_number, ''));
    v_paid_out_by_name text := btrim(coalesce(p_paid_out_by_name, ''));
begin
    -- The payout receipt is the proof the finder collected the money, so the
    -- finder, the ID presented and the receipt number are all required.
    if v_finder_name = '' then
        raise exception 'A finder name is required.'
            using errcode = '22023';
    end if;
    if v_id_type = '' then
        raise exception 'An ID type is required.'
            using errcode = '22023';
    end if;
    if v_id_last4 = '' then
        raise exception 'The last 4 digits of the finder''s ID are required.'
            using errcode = '22023';
    end if;
    -- Full ID numbers, letters and short values are refused here by name.
    if v_id_last4 !~ '^[0-9]{4}$' then
        raise exception 'Enter only the last 4 digits of the ID number.'
            using errcode = '22023';
    end if;
    if v_receipt_no = '' then
        raise exception 'A payout receipt number is required.'
            using errcode = '22023';
    end if;
    -- US-43: the staff member working the counter is recorded by name.
    if v_paid_out_by_name = '' then
        raise exception 'A paid-out-by name is required.'
            using errcode = '22023';
    end if;
    if char_length(v_paid_out_by_name) > 80 then
        raise exception 'The paid-out-by name must be 80 characters or fewer.'
            using errcode = '22023';
    end if;

    -- Only the signed-in office holding the item may pay it out.
    select id into v_office_id
    from public.offices
    where auth_user_id = auth.uid() and status = 'active';

    if v_office_id is null then
        raise exception 'Only the signed-in office can release a cash reward.'
            using errcode = '42501';
    end if;

    -- Lock the custody row so a payout and an owner claim cannot both win.
    select holding_office_id, status, is_cash, cash_amount, reward_date
      into v_holding_office_id, v_status, v_is_cash, v_cash_amount, v_reward_date
    from public.items
    where id = p_item_id
    for update;

    if not found or v_holding_office_id is distinct from v_office_id then
        raise exception 'Item % is not held by this office.', p_item_id
            using errcode = '42501';
    end if;

    -- A repeat confirmation is not a second payout: the first receipt stands.
    if v_status = 'paid_to_finder' then
        raise exception 'The finder reward for item % has already been paid out.', p_item_id
            using errcode = '55000';
    end if;
    if v_status <> 'held' then
        raise exception 'Item % has already been released or is no longer held.', p_item_id
            using errcode = '55000';
    end if;

    -- Only held cash with an amount to hand over can be paid out.
    if v_is_cash is not true or coalesce(v_cash_amount, 0) <= 0 then
        raise exception 'Item % is not a held cash item with an amount to pay out.', p_item_id
            using errcode = '55000';
    end if;

    -- The six-month window from date_received (US-27/US-28) must have closed.
    if v_reward_date is null or v_reward_date > v_today then
        raise exception 'The six-month reward date for item % has not arrived yet.', p_item_id
            using errcode = '55000';
    end if;

    update public.items
    set
        status = 'paid_to_finder',
        finder_payout_name = v_finder_name,
        finder_payout_id_type = v_id_type,
        finder_payout_id_last4 = v_id_last4,
        finder_payout_receipt_no = v_receipt_no,
        -- Art. 719: the finder receives the full amount held.
        finder_payout_amount = v_cash_amount,
        finder_payout_by = v_office_id,
        finder_payout_at = timezone('utc'::text, now()),
        finder_payout_by_name = v_paid_out_by_name,
        updated_at = timezone('utc'::text, now())
    where id = p_item_id
      and holding_office_id = v_office_id
      and status = 'held';

    if not found then
        raise exception 'Item % could not be paid out.', p_item_id
            using errcode = '55000';
    end if;
end;
$$;

revoke all on function public.release_cash_reward_to_finder(uuid, text, text, text, text, text)
    from public, anon;
grant execute on function public.release_cash_reward_to_finder(uuid, text, text, text, text, text)
    to authenticated;


-- ============================================================================
-- 8c. RPC: HOLDING-OFFICE CUSTODY RECORD (#158, US-34)
-- The payout receipt and owner-claim record of a paid-out or released item,
-- for the office holding it only. The migration is
-- supabase/migrations/20261129180000_us34_item_custody_record.sql.
-- ============================================================================
-- US-43 adds the handler-name columns, changing the OUT list, so the
-- one-argument signature is dropped before the replacement is created.
drop function if exists public.get_item_custody_record(uuid);

create or replace function public.get_item_custody_record(p_item_id uuid)
returns table (
    id uuid,
    ref_code text,
    title text,
    category text,
    status text,
    is_high_value_cash boolean,
    holding_office_name text,
    received_by_name text,
    -- Finder payout (Civil Code Art. 719)
    finder_payout_name text,
    finder_payout_id_type text,
    finder_payout_id_last4 text,
    finder_payout_receipt_no text,
    finder_payout_amount numeric,
    finder_payout_office_name text,
    finder_payout_by_name text,
    finder_payout_at timestamptz,
    -- Release to the owner
    claimant_name text,
    claimant_id_last4 text,
    releasing_office_name text,
    released_at timestamptz,
    released_by_name text,
    -- Art. 720: a past-due owner claim cancels the payout and owes one-tenth
    pending_payout_cancelled_at timestamptz,
    pending_payout_cancelled_office_name text,
    pending_payout_cancel_reason text,
    one_tenth_reward_amount numeric,
    one_tenth_reward_receipt_no text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    v_office_id text;
    v_holder text;
begin
    select o.id into v_office_id
      from public.offices o
     where o.auth_user_id = auth.uid()
       and o.status = 'active';
    if v_office_id is null then
        raise exception 'Only an active office can read custody records.'
            using errcode = '42501';
    end if;

    select i.holding_office_id into v_holder
      from public.items i
     where i.id = p_item_id
       and i.status in ('paid_to_finder', 'released');
    if v_holder is null then
        return;
    end if;
    if v_holder is distinct from v_office_id then
        raise exception 'Only the office holding this item can read its record.'
            using errcode = '42501';
    end if;

    return query
        select
            i.id,
            i.ref_code,
            i.title,
            i.category,
            i.status,
            i.is_high_value_cash,
            holder.name,
            i.received_by_name,
            i.finder_payout_name,
            i.finder_payout_id_type,
            i.finder_payout_id_last4,
            i.finder_payout_receipt_no,
            i.finder_payout_amount,
            payer.name,
            i.finder_payout_by_name,
            i.finder_payout_at,
            i.claimant_name,
            nullif(right(btrim(coalesce(i.claimant_id_ref, '')), 4), ''),
            releaser.name,
            i.released_at,
            i.released_by_name,
            i.pending_payout_cancelled_at,
            canceller.name,
            i.pending_payout_cancel_reason,
            i.one_tenth_reward_amount,
            i.one_tenth_reward_receipt_no
        from public.items i
        join public.offices holder on holder.id = i.holding_office_id
        left join public.offices payer on payer.id = i.finder_payout_by
        left join public.offices releaser on releaser.id = i.releasing_office_id
        left join public.offices canceller on canceller.id = i.pending_payout_cancelled_by
        where i.id = p_item_id;
end;
$$;

revoke all on function public.get_item_custody_record(uuid) from public, anon;
grant execute on function public.get_item_custody_record(uuid) to authenticated;

-- ============================================================================
-- 9. RPC: CUSTODY TRANSFER TRANSACTION
-- Moves physical custody between participating desks while preserving searchability.
-- ============================================================================
create or replace function public.transfer_item_custody(
    p_item_id uuid,
    p_new_office_id text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_office_id text;
begin
    -- Only the signed-in office currently holding the item may hand it over.
    select id into v_office_id
    from public.offices
    where auth_user_id = auth.uid() and status = 'active';

    if v_office_id is null then
        raise exception 'Only a signed-in office can transfer custody.'
            using errcode = '42501';
    end if;

    update public.items
    set
        holding_office_id = p_new_office_id,
        updated_at = timezone('utc'::text, now())
    where id = p_item_id
      and holding_office_id = v_office_id
      -- Only live custody can move. A released record keeps the office that
      -- performed the release, even if a transfer races the confirmation.
      and status = 'held';

    if not found then
        raise exception 'Item % is not held by this office.', p_item_id
            using errcode = '42501';
    end if;
end;
$$;

revoke all on function public.transfer_item_custody(uuid, text) from public, anon;
grant execute on function public.transfer_item_custody(uuid, text) to authenticated;

-- ============================================================================
-- 9b. RPC: RECORD A CASH AMOUNT ON AN EXISTING ITEM (US-46)
-- Cash rows recorded before US-46 may have a null amount. Counter staff at the
-- holding office can correct that without touching the public API. The update
-- recomputes the generated is_high_value_cash flag automatically.
-- ============================================================================
create or replace function public.set_item_cash_amount(
    p_item_id uuid,
    p_cash_amount numeric
)
returns table (
    cash_amount numeric,
    is_high_value_cash boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_office_id text;
    v_holding_office_id text;
    v_status text;
    v_is_cash boolean;
    v_amount numeric(10, 2);
begin
    if p_item_id is null then
        raise exception 'An item is required.'
            using errcode = '22023';
    end if;
    if p_cash_amount is null or p_cash_amount <= 0 then
        raise exception 'A cash amount greater than zero is required.'
            using errcode = '22023';
    end if;
    v_amount := round(p_cash_amount, 2);

    select id into v_office_id
      from public.offices
     where auth_user_id = auth.uid() and status = 'active';
    if v_office_id is null then
        raise exception 'Only an active office can record a cash amount.'
            using errcode = '42501';
    end if;

    select holding_office_id, status, is_cash
      into v_holding_office_id, v_status, v_is_cash
      from public.items
     where id = p_item_id
     for update;
    if not found or v_holding_office_id is distinct from v_office_id then
        raise exception 'Only the office holding item % can record its cash amount.', p_item_id
            using errcode = '42501';
    end if;
    if v_status <> 'held' then
        raise exception 'Item % is no longer held; its cash amount cannot change.', p_item_id
            using errcode = '55000';
    end if;
    if v_is_cash is not true then
        raise exception 'Item % is not a cash item.', p_item_id
            using errcode = '55000';
    end if;

    update public.items
       set cash_amount = v_amount,
           updated_at = timezone('utc'::text, now())
     where id = p_item_id
       and holding_office_id = v_office_id
       and status = 'held'
       and is_cash = true;

    if not found then
        raise exception 'Item % could not be updated.', p_item_id
            using errcode = '55000';
    end if;

    return query
        select i.cash_amount, i.is_high_value_cash
          from public.items i
         where i.id = p_item_id;
end;
$$;

revoke all on function public.set_item_cash_amount(uuid, numeric)
    from public, anon;
grant execute on function public.set_item_cash_amount(uuid, numeric)
    to authenticated;

-- ============================================================================
-- 10. STAFF ACTION VIEW (US-28)
-- Cash held by the signed-in office that is due, or due within 14 days, for
-- the finder payout. Listed once each, judged by the Asia/Manila date.
-- ============================================================================
-- The column list changes, which CREATE OR REPLACE VIEW cannot do.
drop view if exists public.staff_reminders_view;

create view public.staff_reminders_view
with (security_invoker = true)
as
with campus as (
    select (now() at time zone 'Asia/Manila')::date as today
)
select
    i.id,
    i.ref_code,
    i.title,
    i.holding_office_id,
    case
        when i.reward_date <= campus.today then 'due'
        else 'approaching'
    end as reminder_type,
    i.reward_date,
    (i.reward_date - campus.today) as days_until_reward,
    i.cash_amount,
    i.is_high_value_cash,
    i.finder_name,
    i.finder_contact
from public.items i
cross join campus
join public.offices o
  on o.id = i.holding_office_id
 and o.auth_user_id = auth.uid()
 and o.status = 'active'
where i.is_cash = true
  and i.status = 'held'
  and i.reward_date is not null
  and i.reward_date <= campus.today + 14;

-- Counter sessions only. The office join above already returns nothing for
-- an admin or any session without an active office row.
revoke all on public.staff_reminders_view from anon, public;
grant select on public.staff_reminders_view to authenticated;

-- ============================================================================
-- 11. RPC: CENTRAL ADMINISTRATIVE USAGE REPORT
-- Per-office counts for US-30: logged, released to owner, paid to finder
-- (US-34) and currently held. Counts only, no private citizen data. The
-- migration is supabase/migrations/20261129150000_us30_usage_report.sql.
-- ============================================================================
create or replace function public.get_usage_report(
    p_start_date date,
    p_end_date date,
    p_office_id text default null
)
returns table (
    office_id text,
    office_name text,
    items_logged bigint,
    items_released bigint,
    items_paid_to_finder bigint,
    items_currently_held bigint
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    -- The report spans every office, so it is reserved for the central admin.
    -- The role check runs before validation so non-admins get one answer.
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can view the usage report.'
            using errcode = '42501';
    end if;

    if p_start_date is null or p_end_date is null or p_start_date > p_end_date then
        raise exception 'The report needs a start date on or before its end date.'
            using errcode = '22023';
    end if;

    -- One scalar count per column, so the four office attributions never
    -- multiply each other through a shared join.
    return query
        select
            o.id,
            o.name,
            (
                select count(*)
                from public.items i
                where i.logging_office_id = o.id
                  and i.date_received between p_start_date and p_end_date
            ),
            (
                select count(*)
                from public.items i
                where i.releasing_office_id = o.id
                  and i.status = 'released'
                  and (i.released_at at time zone 'Asia/Manila')::date
                      between p_start_date and p_end_date
            ),
            (
                select count(*)
                from public.items i
                where i.finder_payout_by = o.id
                  and i.status = 'paid_to_finder'
                  and (i.finder_payout_at at time zone 'Asia/Manila')::date
                      between p_start_date and p_end_date
            ),
            (
                select count(*)
                from public.items i
                where i.holding_office_id = o.id
                  and i.status = 'held'
            )
        from public.offices o
        where p_office_id is null or o.id = p_office_id
        order by o.name;
end;
$$;

revoke all on function public.get_usage_report(date, date, text)
    from public, anon;
grant execute on function public.get_usage_report(date, date, text)
    to authenticated;

-- Central admin only: the login email behind each office's shared account.
-- The address lives in auth.users, not on the anon-readable offices table, so
-- it is never published with the directory. The role comes from app_metadata,
-- which only the service_role can write (same rule as _shared/adminAuth.ts).
create or replace function public.list_office_logins()
returns table (office_id text, email text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can list office logins.'
            using errcode = '42501';
    end if;

    return query
        select o.id, u.email::text
        from public.offices o
        join auth.users u on u.id = o.auth_user_id;
end;
$$;

revoke all on function public.list_office_logins() from public, anon;
grant execute on function public.list_office_logins() to authenticated;


-- ============================================================================
-- 11b. LOGIN HISTORY (US-37)
-- Append-only audit of office and admin sign-ins. No client role holds a table
-- privilege: RLS is on and every grant is revoked, so the SECURITY DEFINER
-- functions below are the only way to write or read a row. `office_id` is text
-- because public.offices.id is text, which is also why the admin filter takes
-- text rather than uuid.
-- ============================================================================
create table if not exists public.login_history (
    id uuid primary key default gen_random_uuid(),
    occurred_at timestamptz not null default now(),
    user_id uuid null references auth.users(id) on delete set null,
    account_label text not null,
    office_id text null references public.offices(id) on delete set null,
    role text not null check (role in ('office_staff', 'central_admin', 'unknown')),
    status text not null check (status in ('success', 'failed')),
    failure_reason text null,
    device_info text not null default ''
);

create index if not exists login_history_occurred_at_idx
    on public.login_history (occurred_at desc);
create index if not exists login_history_office_idx
    on public.login_history (office_id, occurred_at desc);
create index if not exists login_history_status_idx
    on public.login_history (status, occurred_at desc);

alter table public.login_history enable row level security;

revoke all on table public.login_history from public, anon, authenticated;

-- #155: private audit of retention prunes. No client role holds a privilege.
create table if not exists public.login_history_prune_audit (
    id uuid primary key default gen_random_uuid(),
    pruned_at timestamptz not null default now(),
    pruned_by uuid null references auth.users(id) on delete set null,
    retain_days integer not null check (retain_days >= 30),
    deleted_count bigint not null check (deleted_count >= 0)
);

create index if not exists login_history_prune_audit_pruned_at_idx
    on public.login_history_prune_audit (pruned_at desc);

alter table public.login_history_prune_audit enable row level security;

revoke all on table public.login_history_prune_audit
    from public, anon, authenticated, service_role;

-- #154: private per-source rate-limit buckets for anonymous failed sign-ins.
-- The migration is supabase/migrations/20261129170000_login_history_bucketed_rate_limit.sql;
-- #182 (20261130030000_login_attempt_ip_first_buckets.sql) changed the IP source
-- and bucket order in record_login_attempt.
create table if not exists public.login_attempt_buckets (
    bucket text not null,
    window_start timestamptz not null,
    hits integer not null default 0,
    primary key (bucket, window_start)
);

create index if not exists login_attempt_buckets_window_idx
    on public.login_attempt_buckets (window_start);

alter table public.login_attempt_buckets enable row level security;

revoke all on table public.login_attempt_buckets from public, anon, authenticated;

create or replace function public.record_login_attempt(
    p_account        text,
    p_status         text,
    p_failure_reason text default null,
    p_device_info    text default ''
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_user_id   uuid := auth.uid();
    v_role      text := 'unknown';
    v_office_id text;
    v_office    text;
    v_account   text;
    v_device    text;
    v_reason    text;
    v_recent    bigint;
    v_window    timestamptz;
    v_headers   json;
    v_ip        text;
begin
    -- Both free-text fields are bounded so a scripted caller cannot bloat the
    -- table or smuggle a long payload into the admin view.
    v_account := left(btrim(coalesce(p_account, '')), 200);
    v_device  := left(btrim(coalesce(p_device_info, '')), 200);

    if p_status is distinct from 'success' then
        -- A signed-out caller has no session to attribute the row to. Each
        -- account label and client IP gets its own one-minute bucket (#154), so
        -- one scripted source cannot crowd out everyone else; when a cap trips
        -- the RPC still returns void.
        if v_user_id is null then
            -- Shared ceiling: a backstop against a flood that rotates every
            -- bucket key, not the everyday limit.
            select count(*)
              into v_recent
              from public.login_history lh
             where lh.user_id is null
               and lh.occurred_at > now() - interval '1 minute';
            if v_recent >= 1000 then
                return;
            end if;

            v_window := date_trunc('minute', now());
            delete from public.login_attempt_buckets b
             where b.window_start < v_window - interval '5 minutes';

            -- PostgREST exposes the request headers as JSON (#182). The hosted
            -- edge is Cloudflare, which sets cf-connecting-ip itself; the first
            -- x-forwarded-for entry is a client-forgeable fallback for local
            -- and self-hosted stacks. A missing or unreadable header just skips
            -- the IP bucket.
            begin
                v_headers := nullif(current_setting('request.headers', true), '')::json;
                v_ip := left(btrim(coalesce(
                    nullif(btrim(v_headers ->> 'cf-connecting-ip'), ''),
                    split_part(v_headers ->> 'x-forwarded-for', ',', 1)
                )), 64);
            exception when others then
                v_ip := null;
            end;

            -- IP first, and a bucket only counts kept attempts (#182): a full
            -- bucket is not incremented, so a source whose IP bucket is full
            -- cannot spend any account's budget.
            if coalesce(v_ip, '') <> '' then
                insert into public.login_attempt_buckets as b (bucket, window_start, hits)
                values ('ip:' || md5(v_ip), v_window, 1)
                on conflict (bucket, window_start) do update set hits = b.hits + 1
                 where b.hits < 30;
                if not found then
                    return;
                end if;
            end if;

            insert into public.login_attempt_buckets as b (bucket, window_start, hits)
            values ('account:' || md5(lower(v_account)), v_window, 1)
            on conflict (bucket, window_start) do update set hits = b.hits + 1
             where b.hits < 10;
            if not found then
                -- The account is capped: give back the IP slot this attempt took.
                if coalesce(v_ip, '') <> '' then
                    update public.login_attempt_buckets b set hits = b.hits - 1
                     where b.bucket = 'ip:' || md5(v_ip) and b.window_start = v_window;
                end if;
                return;
            end if;
        end if;

        -- The failure branch touches no user or office row. Whatever the caller
        -- claimed is reduced to one coarse bucket, and the row is written the
        -- same way for an unknown account as for a real one. `inactive_office`
        -- is only trusted with a session, so an anonymous caller cannot spoof it.
        v_reason := case
            when p_failure_reason = 'inactive_office' and v_user_id is null
                then 'auth_error'
            when p_failure_reason in (
                'invalid_credentials', 'inactive_office', 'auth_error'
            ) then p_failure_reason
            else 'auth_error'
        end;

        insert into public.login_history (
            user_id, account_label, office_id, role, status, failure_reason,
            device_info
        ) values (
            null,
            coalesce(nullif(v_account, ''), 'Unknown account'),
            null,
            'unknown',
            'failed',
            v_reason,
            v_device
        );
        return;
    end if;

    -- A success claim with no session is not evidence of anything, so nothing
    -- is written and the caller learns nothing from the silence.
    if v_user_id is null then
        return;
    end if;

    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'central_admin' then
        v_role := 'central_admin';
        -- The JWT email is authoritative; the submitted label is only a fallback.
        v_account := left(coalesce(nullif(auth.jwt() ->> 'email', ''), v_account), 200);
    else
        select o.id, o.name
          into v_office_id, v_office
          from public.offices o
         where o.auth_user_id = v_user_id
           and o.status = 'active';

        if found then
            v_role := 'office_staff';
            v_account := v_office;
        else
            -- Authenticated but not linked to an active office yet, so the row
            -- stays role-less rather than borrowing an office it does not hold.
            v_office_id := null;
            v_account := left(coalesce(nullif(v_account, ''), 'Unknown account'), 200);
        end if;
    end if;

    insert into public.login_history (
        user_id, account_label, office_id, role, status, failure_reason,
        device_info
    ) values (
        v_user_id,
        coalesce(nullif(v_account, ''), 'Unknown account'),
        v_office_id,
        v_role,
        'success',
        null,
        v_device
    );
end;
$$;

revoke all on function public.record_login_attempt(text, text, text, text)
    from public;
grant execute on function public.record_login_attempt(text, text, text, text)
    to anon, authenticated;

create or replace function public.admin_list_login_history(
    p_office_id text default null,
    p_search    text default null,
    p_status    text default null,
    p_date_from timestamptz default null,
    p_date_to   timestamptz default null,
    p_limit     int default 10,
    p_offset    int default 0,
    p_role      text default null
)
returns table (
    id             uuid,
    occurred_at    timestamptz,
    account_label  text,
    office_id      text,
    role           text,
    status         text,
    failure_reason text,
    device_info    text,
    total_count    bigint
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    v_search text := nullif(btrim(coalesce(p_search, '')), '');
begin
    -- The role is re-checked here, not trusted from the page. A signed-out
    -- caller has no role claim, so every non-admin path raises the same 42501.
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can view login history.'
            using errcode = '42501';
    end if;

    return query
        select lh.id,
               lh.occurred_at,
               lh.account_label,
               lh.office_id,
               lh.role,
               lh.status,
               lh.failure_reason,
               lh.device_info,
               -- Window count runs before LIMIT/OFFSET, so each row carries
               -- the filtered total.
               count(*) over () as total_count
        from public.login_history lh
        where (p_office_id is null or lh.office_id = p_office_id)
          and (p_role is null or lh.role = p_role)
          -- position() keeps a typed % or _ literal instead of a wildcard.
          and (v_search is null
               or position(lower(v_search) in lower(lh.account_label)) > 0)
          and (p_status is null or lh.status = p_status)
          and (p_date_from is null or lh.occurred_at >= p_date_from)
          and (p_date_to is null or lh.occurred_at <= p_date_to)
          -- The retention window holds even if the trigger has not fired yet.
          and lh.occurred_at >= now() - interval '30 days'
        order by lh.occurred_at desc, lh.id desc
        limit least(greatest(coalesce(p_limit, 10), 1), 100)
        offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

revoke all on function public.admin_list_login_history(
    text, text, text, timestamptz, timestamptz, int, int, text
) from public, anon;
grant execute on function public.admin_list_login_history(
    text, text, text, timestamptz, timestamptz, int, int, text
) to authenticated;

-- ----------------------------------------------------------------------------
-- Retention: remove rows past the fixed window on the next write.
--
-- A statement-level trigger keeps the delete out of record_login_attempt, so
-- the rate-limit buckets and the IP-first order are untouched. The delete is an
-- index range over login_history_occurred_at_idx and only runs when a row is
-- appended, so an idle site keeps its old rows until the next sign-in.
-- ----------------------------------------------------------------------------
create or replace function public.prune_login_history_retention()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    delete from public.login_history lh
     where lh.occurred_at < now() - interval '30 days';
    return null;
end;
$$;

revoke all on function public.prune_login_history_retention()
    from public, anon, authenticated, service_role;

drop trigger if exists login_history_retention_30d on public.login_history;
create trigger login_history_retention_30d
    after insert on public.login_history
    for each statement
    execute function public.prune_login_history_retention();

create or replace function public.admin_prune_login_history()
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_deleted bigint;
begin
    -- Same guard as admin_list_login_history: signed-out and non-admin callers
    -- receive one identical 42501.
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin' then
        raise exception 'Only the central admin can prune login history.'
            using errcode = '42501';
    end if;

    delete from public.login_history lh
     where lh.occurred_at < now() - interval '30 days';

    get diagnostics v_deleted = row_count;

    -- Written in the same transaction as the delete: if the audit insert
    -- fails, the prune rolls back instead of deleting untraceable rows.
    insert into public.login_history_prune_audit (pruned_by, retain_days, deleted_count)
    values (auth.uid(), 30, v_deleted);

    return v_deleted;
end;
$$;

revoke all on function public.admin_prune_login_history()
    from public, anon;
grant execute on function public.admin_prune_login_history()
    to authenticated;


-- ============================================================================
-- 12. SECURITY & ROW LEVEL SECURITY (RLS) POLICIES
-- Balances unauthenticated public search with protected counter operations.
-- ============================================================================
alter table public.offices enable row level security;
alter table public.items enable row level security;
alter table public.found_reports enable row level security;
alter table public.lost_reports enable row level security;
alter table public.dismissed_matches enable row level security;

-- Offices: Everyone can view the physical directory
create policy "Offices are viewable by everyone" 
on public.offices for select to public using (true);

-- Items: the public has NO direct table access. A row-only RLS policy would
-- still expose every column of a held item through PostgREST, including the
-- verification notes in `description` and the physical `storage_location`, so
-- the public read policy is dropped and anon's SELECT privilege revoked. Public
-- search goes exclusively through the SECURITY DEFINER match_items RPC, which
-- returns only the safe projection. Offices read their own held items
-- (policy below); the seeding script uses the service role.
revoke all on table public.items from anon;
revoke select on public.items from public;
-- US-34: keep the write privileges closed too. The payout record and finder ID
-- suffix live on this table, so no anonymous client may write it either.
revoke insert, update, delete on public.items from public;
drop policy if exists "Public can view held items" on public.items;
grant select on public.items to service_role;

-- #163: an office reads only the items it holds, and writes none directly.
-- Every write goes through a SECURITY DEFINER RPC; the central admin reads
-- through RPCs too. The migration is
-- supabase/migrations/20261129190000_scope_items_rls_to_holding_office.sql.
create policy "Offices read the items they hold"
on public.items for select to authenticated
using (
    holding_office_id in (
        select o.id
          from public.offices o
         where o.auth_user_id = (select auth.uid())
           and o.status = 'active'
    )
);

revoke all on table public.items from authenticated;
grant select on table public.items to authenticated;

-- Found Reports: Public can insert new self-reports; staff can review all
create policy "Anyone can submit a found report" 
on public.found_reports for insert to public with check (true);

create policy "Staff can manage found reports" 
on public.found_reports for all to authenticated using (true);

-- Lost Reports: Public can insert search alerts; only staff can view contacts.
-- There is deliberately no anon SELECT policy: contact_info is PII. The public
-- reads only the SECURITY DEFINER submission receipt (the ref_code); closure
-- is staff-only through the counter RPCs (issue #193). Table SELECT is revoked
-- from authenticated too, so neither contact_info nor the report rows are
-- reachable through PostgREST.
create policy "Anyone can submit a lost report" 
on public.lost_reports for insert to public with check (true);

create policy "Staff can view and manage lost reports" 
on public.lost_reports for all to authenticated using (true);

revoke select on public.lost_reports from anon;
revoke select on public.lost_reports from authenticated;
revoke select on public.lost_reports from public;
grant select on public.lost_reports to service_role;

-- Dismissed Matches: Authenticated counter staff only
create policy "Staff can manage dismissed matches" 
on public.dismissed_matches for all to authenticated using (true);


-- ============================================================================
-- 9b. CONTACT FORMAT HELPER (issue #231)
--
-- One rule for every contact the forms save: a valid email address or a
-- Philippine mobile number (09XXXXXXXXX or +639XXXXXXXXX, spaces and dashes
-- allowed). Mirrors web/src/lib/contactFormat.js. Internal only: the save
-- RPCs are SECURITY DEFINER and reach it as their owner, so client roles get
-- no EXECUTE grant. Existing rows are never re-checked; only the save RPCs
-- below apply the rule to new writes.
-- ============================================================================
create or replace function public.is_valid_contact(p_contact text)
returns boolean
language sql
immutable
set search_path = public
as $$
    select p_contact is not null and (
        btrim(p_contact) ~ '^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$'
        or regexp_replace(replace(btrim(p_contact), '-', ''), '\s', '', 'g')
            ~ '^(\+639[0-9]{9}|09[0-9]{9})$'
    );
$$;

revoke all on function public.is_valid_contact(text)
    from public, anon, authenticated, service_role;


-- ============================================================================
-- 10. PUBLIC LOST-REPORT SUBMISSION RPC
--
-- Why this exists: lost_reports has an INSERT policy for `anon` but no SELECT
-- policy (contact_info is staff-visible PII, so an anon SELECT policy would
-- leak every report). Without SELECT, PostgREST cannot return the inserted
-- row, so an anonymous client can never read back the generated ref_code.
-- This SECURITY DEFINER function inserts and returns only the ref_code. There
-- is no close_key or close link (issue #193): closure is staff-only.
-- ============================================================================
create or replace function public.submit_lost_report(
    p_description     text,
    p_area_route      text,
    p_date_lost       date,
    p_contact_info    text default null,
    p_image_url       text default null,
    p_embedding       vector(512) default null,
    p_text_embedding  vector(384) default null,
    p_image_embedding vector(512) default null,
    p_time_lost       time default null
)
returns table (ref_code text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_ref_code text;
begin
    if p_description is null or btrim(p_description) = '' then
        raise exception 'A description is required.' using errcode = '22023';
    end if;
    if p_area_route is null or btrim(p_area_route) = '' then
        raise exception 'An area or route is required.' using errcode = '22023';
    end if;
    if p_date_lost is null then
        raise exception 'A date is required.' using errcode = '22023';
    end if;
    if p_date_lost > (now() at time zone 'Asia/Manila')::date then
        raise exception 'The date cannot be in the future.' using errcode = '22023';
    end if;
    if p_date_lost < (now() at time zone 'Asia/Manila')::date - 30 then
        raise exception 'The date cannot be more than 30 days ago.' using errcode = '22023';
    end if;
    if p_contact_info is not null and btrim(p_contact_info) <> ''
        and not public.is_valid_contact(p_contact_info) then
        raise exception 'Enter a valid email address or mobile number.'
            using errcode = '22023';
    end if;
    if p_embedding is null then
        raise exception 'An embedding is required.' using errcode = '22023';
    end if;

    insert into public.lost_reports
        (description, area_route, date_lost, time_lost, contact_info, image_url,
         embedding, text_embedding, image_embedding)
    values
        (btrim(p_description),
         btrim(p_area_route),
         p_date_lost,
         p_time_lost,
         nullif(btrim(coalesce(p_contact_info, '')), ''),
         nullif(btrim(coalesce(p_image_url, '')), ''),
         p_embedding,
         p_text_embedding,
         p_image_embedding)
    returning lost_reports.ref_code into v_ref_code;

    return query select v_ref_code;
end;
$$;

revoke all on function public.submit_lost_report(
    text, text, date, text, text, vector, vector, vector, time
) from public;
grant execute on function public.submit_lost_report(
    text, text, date, text, text, vector, vector, vector, time
) to anon, authenticated;


-- ============================================================================
-- 13b. STAFF COUNTER CLOSE RPCS (issue #193)
--
-- Closure is staff-only. A citizen brings their ref_code to any office; the
-- caller must be a signed-in active office or the central admin, and the
-- projection never includes contact_info. There is no public close RPC.
-- ============================================================================
create or replace function public.staff_lookup_lost_report(p_ref_code text)
returns table (
    ref_code    text,
    description text,
    area_route  text,
    date_lost   date,
    time_lost   time,
    status      text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    v_ref_code text := upper(btrim(coalesce(p_ref_code, '')));
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin'
       and not exists (
           select 1
           from public.offices o
           where o.auth_user_id = auth.uid()
             and o.status = 'active'
       ) then
        raise exception 'Only signed-in counter staff can look up lost reports.'
            using errcode = '42501';
    end if;

    if v_ref_code = '' then
        return;
    end if;

    -- The projection is the whole contract with the counter UI: no contact_info,
    -- so a compromised staff session cannot harvest PII with this call alone.
    return query
        select lr.ref_code,
               lr.description,
               lr.area_route,
               lr.date_lost,
               lr.time_lost,
               lr.status
        from public.lost_reports lr
        where lr.ref_code = v_ref_code;
end;
$$;

revoke all on function public.staff_lookup_lost_report(text) from public, anon;
grant execute on function public.staff_lookup_lost_report(text) to authenticated;


-- ============================================================================
-- 13c-ii. OPEN LOST-REPORT QUEUE (US-44)
--
-- The counter queue is citywide: a report filed near one counter is just as
-- likely to be closed at another, so the caller's office does not filter it.
-- The projection is the whole contract with the queue UI: no contact_info
-- leaves the database here.
-- ============================================================================
create or replace function public.staff_list_open_lost_reports()
returns table (
    id          uuid,
    ref_code    text,
    description text,
    image_url   text,
    area_route  text,
    date_lost   date,
    created_at  timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin'
       and not exists (
           select 1
           from public.offices o
           where o.auth_user_id = auth.uid()
             and o.status = 'active'
       ) then
        raise exception 'Only signed-in counter staff can list lost reports.'
            using errcode = '42501';
    end if;

    return query
        select lr.id,
               lr.ref_code,
               lr.description,
               lr.image_url,
               lr.area_route,
               lr.date_lost,
               lr.created_at
        from public.lost_reports lr
        where lr.status = 'open'
          and lr.closed_at is null
        order by lr.created_at desc, lr.ref_code desc;
end;
$$;

revoke all on function public.staff_list_open_lost_reports() from public, anon;
grant execute on function public.staff_list_open_lost_reports() to authenticated;


-- ============================================================================
-- 13c-iii. STAFF CLOSE WITH A REASON (US-44)
--
-- The reason is required: claimed, invalid, duplicate, or other with a note.
-- Only 'open' may change; a second counter cannot overwrite a closure's audit
-- fields.
-- ============================================================================
create or replace function public.staff_close_lost_report(
    p_ref_code text,
    p_reason   text,
    p_note     text default null
)
returns table (ref_code text, status text, closed_at timestamptz)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_ref_code  text := upper(btrim(coalesce(p_ref_code, '')));
    v_reason    text := lower(btrim(coalesce(p_reason, '')));
    v_note      text := nullif(btrim(coalesce(p_note, '')), '');
    v_id        uuid;
    v_status    text;
    v_closed_at timestamptz;
begin
    if coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'central_admin'
       and not exists (
           select 1
           from public.offices o
           where o.auth_user_id = auth.uid()
             and o.status = 'active'
       ) then
        raise exception 'Only signed-in counter staff can close lost reports.'
            using errcode = '42501';
    end if;

    if v_ref_code = '' then
        raise exception 'A reference code is required.' using errcode = '22023';
    end if;

    if v_reason not in ('claimed', 'invalid', 'duplicate', 'other') then
        raise exception 'Choose a close reason: claimed, invalid, duplicate or other.'
            using errcode = '22023';
    end if;

    if v_reason = 'other' and v_note is null then
        raise exception 'A short note is required when the reason is other.'
            using errcode = '22023';
    end if;

    if v_note is not null and char_length(v_note) > 280 then
        raise exception 'The close note cannot be longer than 280 characters.'
            using errcode = '22023';
    end if;

    select lr.id, lr.status, lr.closed_at
      into v_id, v_status, v_closed_at
    from public.lost_reports lr
    where lr.ref_code = v_ref_code
    for update;

    if not found then
        raise exception 'No lost report found for that reference code.'
            using errcode = 'P0002';
    end if;

    if v_status <> 'open' then
        return query select v_ref_code, v_status, v_closed_at;
        return;
    end if;

    update public.lost_reports
       set status = 'closed',
           closed_at = timezone('utc'::text, now()),
           closed_by = 'staff',
           close_reason = v_reason,
           close_note = v_note
     where lost_reports.id = v_id
       and lost_reports.status = 'open'
    returning lost_reports.closed_at into v_closed_at;

    return query select v_ref_code, 'closed'::text, v_closed_at;
end;
$$;

revoke all on function public.staff_close_lost_report(text, text, text)
    from public, anon;
grant execute on function public.staff_close_lost_report(text, text, text)
    to authenticated;


-- ============================================================================
-- 13. PUBLIC FOUND-REPORT SUBMISSION RPC
--
-- Mirrors submit_lost_report for the same reason: found_reports has an INSERT
-- policy for `anon` but no SELECT policy (finder_contact is staff-visible PII),
-- so PostgREST cannot return the inserted row and an anonymous client can never
-- read back the generated ref_code. This SECURITY DEFINER function inserts and
-- returns only that code. image_url is required — the finder's photo is uploaded
-- to the item-photos bucket first and stored with the report.
-- ============================================================================
create or replace function public.submit_found_report(
    p_short_note     text,
    p_found_location text,
    p_found_date     date,
    p_image_url      text,
    p_finder_contact text default null,
    p_embedding      vector(512) default null
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_ref_code text;
begin
    if p_short_note is null or btrim(p_short_note) = '' then
        raise exception 'A short note is required.' using errcode = '22023';
    end if;
    if p_found_location is null or btrim(p_found_location) = '' then
        raise exception 'A found location is required.' using errcode = '22023';
    end if;
    if p_found_date is null then
        raise exception 'A date is required.' using errcode = '22023';
    end if;
    if p_found_date > (now() at time zone 'Asia/Manila')::date then
        raise exception 'The date cannot be in the future.' using errcode = '22023';
    end if;
    if p_image_url is null or btrim(p_image_url) = '' then
        raise exception 'A photo is required.' using errcode = '22023';
    end if;
    if p_finder_contact is not null and btrim(p_finder_contact) <> ''
        and not public.is_valid_contact(p_finder_contact) then
        raise exception 'Enter a valid email address or mobile number.'
            using errcode = '22023';
    end if;

    insert into public.found_reports
        (short_note, found_location, found_date, image_url, finder_contact, embedding)
    values
        (btrim(p_short_note),
         btrim(p_found_location),
         p_found_date,
         btrim(p_image_url),
         nullif(btrim(coalesce(p_finder_contact, '')), ''),
         p_embedding)
    returning ref_code into v_ref_code;

    return v_ref_code;
end;
$$;

revoke all on function public.submit_found_report(text, text, date, text, text, vector) from public;
grant execute on function public.submit_found_report(text, text, date, text, text, vector) to anon, authenticated;


-- ============================================================================
-- 14. STORAGE: ITEM PHOTO BUCKET
-- The public bucket behind the found-item report photo upload
-- (web/src/lib/storage.js). A citizen uploads without an account, the returned
-- public URL is stored on found_reports, and counter staff read it back. WebP
-- only, 2 MB, because the client re-encodes and downscales every upload.
--
-- The storage.objects policies below are what make anonymous upload and public
-- read possible: the Storage API evaluates them per request, keyed by bucket_id.
-- RLS is already enabled on storage.objects by Supabase; these policies scope it
-- to this bucket. (Idempotent: safe to re-run.)
-- ============================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('item-photos', 'item-photos', true, 2097152, array['image/webp'])
on conflict (id) do nothing;

-- Citizens upload photos with the anon key, so INSERT is open to `public`.
drop policy if exists "Anyone can upload photos" on storage.objects;
create policy "Anyone can upload photos"
on storage.objects for insert to public
with check (bucket_id = 'item-photos');

-- The bucket is public; the URL is embedded in reports and result cards.
drop policy if exists "Public can view item photos" on storage.objects;
create policy "Public can view item photos"
on storage.objects for select to public
using (bucket_id = 'item-photos');

-- Only authenticated counter staff may remove a photo.
drop policy if exists "Staff can delete photos" on storage.objects;
create policy "Staff can delete photos"
on storage.objects for delete to authenticated
using (bucket_id = 'item-photos');


-- ============================================================================
-- 15. STAFF CUSTODY INTAKE RPC
--
-- The counter page (web/src/pages/StaffIntake.jsx) calls this once the intake
-- photo is in the item-photos bucket and the title/category/description has
-- been embedded. It opens the custody record as 'held' — the status is not a
-- parameter — and stamps the office as both the current holder and the logging
-- desk. Returns the generated ref_code (the custody receipt reference) and the
-- new item's id, which the receipt uses to request reverse matching (US-16).
--
-- Cash is the one category with a statutory rule: the trigger
-- calculate_cash_reward_date() sets reward_date to receipt date + 6 months
-- whenever is_cash is true, so a 'Cash' category is normalised and flagged here.
--
-- p_found_report_id is optional. When the finder already submitted an online
-- report, the same transaction marks it converted_at_intake so it leaves the
-- pending queue. A stale selection (another counter got there first) raises
-- P0002 and rolls the whole insert back.
-- ============================================================================
-- US-5 adds p_ai_caption and US-10 adds p_found_report_id. Drop every prior
-- overload first so only the combined 13-argument signature remains.
-- US-16 changes the return type to table (ref_code, item_id), so the current
-- 15-argument signature is dropped in the same block rather than replaced.
drop function if exists public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric, text, text
);
drop function if exists public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric, text, text, uuid
);
drop function if exists public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric, text, text, text
);
drop function if exists public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric, text, text, uuid, text
);
drop function if exists public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric, text, text, uuid, text, vector, vector
);
drop function if exists public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric, text, text, uuid, text, vector, vector, text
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
        -- US-46: the counter must count the money. A cash row with no amount
        -- cannot carry the high-value flag or the reward and release record.
        if p_cash_amount is null or p_cash_amount <= 0 then
            raise exception 'A cash amount greater than zero is required.'
                using errcode = '22023';
        end if;
        v_amount := round(p_cash_amount, 2);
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
    text, text, text, text, text, text, vector, date, numeric, text, text, uuid, text, vector, vector, text, text
) from public;

-- TEMPORARY (dev mock auth): the web client runs on the anon key because real
-- Supabase Auth / staff provisioning is not wired up yet (see
-- web/src/context/StaffAuthContext.jsx). This grant is what lets that mock
-- session log intake. Revoke the `anon` grant and keep only `authenticated`
-- once the staff provider signs in for real.
grant execute on function public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric, text, text, uuid, text, vector, vector, text, text
) to anon, authenticated;
