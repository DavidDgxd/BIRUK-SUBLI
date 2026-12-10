-- Issue #231: contact fields must hold a real email or PH mobile number.
--
-- Adds the shared is_valid_contact() helper (mirrors
-- web/src/lib/contactFormat.js: a valid email, or 09XXXXXXXXX /
-- +639XXXXXXXXX with spaces and dashes allowed) and enforces it in the
-- three save RPCs, so a contact sent directly to the database is rejected
-- with errcode 22023 instead of being stored uselessly. Blank contacts stay
-- allowed (the lost/found contacts are optional; cash finder details keep
-- their own required check). Signatures and grants are unchanged, and no
-- existing rows are re-checked or rewritten.
--
-- The helper is internal: SECURITY DEFINER callers reach it as their owner,
-- so client roles get no EXECUTE grant (20261129200000 list).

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

create or replace function public.submit_lost_report(
    p_description     text,
    p_area_route      text,
    p_date_lost       date,
    p_contact_info    text default null,
    p_image_url       text default null,
    p_embedding       vector(512) default null,
    p_text_embedding  vector(384) default null,
    p_image_embedding vector(512) default null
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
        (description, area_route, date_lost, contact_info, image_url,
         embedding, text_embedding, image_embedding)
    values
        (btrim(p_description),
         btrim(p_area_route),
         p_date_lost,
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
    text, text, date, text, text, vector, vector, vector
) from public;
grant execute on function public.submit_lost_report(
    text, text, date, text, text, vector, vector, vector
) to anon, authenticated;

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
    p_image_embedding  vector(512) default null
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
        ai_caption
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
        nullif(btrim(coalesce(p_ai_caption, '')), '')
    )
    returning id into v_item_id;

    select i.ref_code into v_ref_code from public.items i where i.id = v_item_id;

    return query select v_ref_code, v_item_id;
end;
$$;

revoke all on function public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric, text, text, uuid, text, vector, vector
) from public;
grant execute on function public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric, text, text, uuid, text, vector, vector
) to anon, authenticated;
