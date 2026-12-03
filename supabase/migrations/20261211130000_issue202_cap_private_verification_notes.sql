-- ============================================================================
-- Issue 202: cap private verification notes at 100 characters.
--
-- The private verification notes are stored in items.description. The web
-- textarea used to allow 1,000 characters and the database did not cap the
-- column at all, so a direct RPC call could store an arbitrarily long note.
--
-- This migration closes the gap at every layer below the form:
--
--   * submit_staff_custody rejects a note longer than 100 characters with
--     SQLSTATE 22023, so a direct RPC call cannot store one either; and
--   * items_description_length enforces char_length(btrim(description))
--     between 1 and 100 for every insert and update, including a plain insert.
--
-- The constraint is NOT VALID so existing long rows do not block deployment;
-- PostgreSQL still enforces it on every new insert and update. Legacy rows are
-- handled deliberately (never silently destroyed) when you are ready to
-- validate the constraint:
--
--   1. Inspect the rows that are over the cap:
--
--        select id, ref_code, char_length(btrim(description)) as note_length
--          from public.items
--         where char_length(btrim(description)) > 100
--         order by note_length desc;
--
--   2. Review each note at the counter and shorten it by hand (or correct any
--      row that should have a note but does not), keeping the identifying
--      marks and serial numbers staff rely on.
--
--   3. Once every row is within 1..100 characters, promote the check:
--
--        alter table public.items validate constraint items_description_length;
--
-- The notes stay staff-only: description is excluded from search_text,
-- text_embedding and every public projection, so this cap changes nothing a
-- visitor can see.
-- ============================================================================

-- Keep the parameter list and return type byte-for-byte compatible with the
-- current US-16 / US-27 / US-43 / US-39 definition so the existing grants
-- survive: create or replace only adds the new length guard to the body.

create or replace function public.submit_staff_custody(
    p_office_id        text,
    p_title            text,
    p_description      text,
    p_storage_location text,
    p_image_url        text,
    p_category         text default 'General',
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
    -- issue 202: the private verification notes (items.description) are capped at
    -- 100 characters. Measured on the trimmed value, matching the constraint.
    if char_length(btrim(p_description)) > 100 then
        raise exception 'Private verification notes cannot exceed 100 characters.'
            using errcode = '22023';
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

    v_category := coalesce(nullif(btrim(p_category), ''), 'General');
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

-- NOT VALID keeps legacy long rows from blocking deployment; PostgreSQL still
-- enforces the check on every new insert and update. See the header for the
-- audit-and-validate steps once existing rows are reviewed.
do $$
begin
    alter table public.items
        add constraint items_description_length check (
            char_length(btrim(description)) between 1 and 100
        ) not valid;
exception
    when duplicate_object then null;
end;
$$;
