-- US-43: record the staff member's name when an item is received,
-- released or paid out.
--
-- The office login is shared, so until individual sign-in (#190) every
-- record only names the office. Three nullable columns carry the handler
-- name per step: received_by_name (submit_staff_custody), released_by_name
-- (release_item_at_counter) and finder_payout_by_name
-- (release_cash_reward_to_finder). Each RPC rejects a missing, blank or
-- over-80-character name with errcode 22023, and the new signatures keep a
-- defaulted final handler-name parameter so older callers fail that same
-- check instead of landing on an ambiguous overload. get_item_custody_record
-- returns the three names to the holding office only; the public read paths
-- (get_item_public, match_items) do not select them. Items recorded before
-- this migration keep null names and read as "Not recorded".

alter table public.items
    add column if not exists received_by_name text,
    add column if not exists released_by_name text,
    add column if not exists finder_payout_by_name text;

drop function if exists public.release_item_at_counter(uuid, text, text, text, text, text, text);

create or replace function public.release_item_at_counter(
    p_item_id uuid,
    p_releasing_office_id text,
    p_claimant_name text,
    p_claimant_id_ref text,
    p_release_notes text default null,
    p_cancel_reason text default null,
    p_one_tenth_reward_receipt_no text default null,
    p_released_by_name text default null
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
    select holding_office_id, status, is_cash, cash_amount, reward_date
      into v_holding_office_id, v_status, v_is_cash, v_cash_amount, v_reward_date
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
    uuid, text, text, text, text, text, text, text
) from public, anon;
grant execute on function public.release_item_at_counter(
    uuid, text, text, text, text, text, text, text
) to authenticated;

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

drop function if exists public.get_item_custody_record(uuid);

create or replace function public.get_item_custody_record(p_item_id uuid)
returns table (
    id uuid,
    ref_code text,
    title text,
    category text,
    status text,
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

drop function if exists public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric, text, text, uuid, text, vector, vector
);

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
    p_received_by_name text default null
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
        ai_caption, received_by_name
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
        v_received_by_name
    )
    returning id into v_item_id;

    select i.ref_code into v_ref_code from public.items i where i.id = v_item_id;

    return query select v_ref_code, v_item_id;
end;
$$;

revoke all on function public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric, text, text, uuid, text, vector, vector, text
) from public;
grant execute on function public.submit_staff_custody(
    text, text, text, text, text, text, vector, date, numeric, text, text, uuid, text, vector, vector, text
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
            when lower(btrim(items.category)) in ('documents / ids', 'document/id') then 'Documents / IDs'
            else items.title
        end as title,
        case when items.is_cash or items.category = 'Cash' then 'Cash' else items.category end as category,
        items.status,
        case when items.is_cash or items.category = 'Cash' or lower(btrim(items.category)) in ('documents / ids', 'document/id') then null else items.image_url end as image_url,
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
      and items.status not in ('released', 'paid_to_finder', 'resolved', 'transferred', 'disposed');
$$;

revoke all on function public.get_item_public(uuid) from public;
grant execute on function public.get_item_public(uuid)
    to anon, authenticated, service_role;
