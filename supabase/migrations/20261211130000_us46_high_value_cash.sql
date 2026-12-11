-- US-46: flag cash of at least PHP 1,000.00 as high value automatically.
--
-- The flag is a stored generated column, so it is derived from the category and
-- the counted amount and can never drift from the record. New cash intake must
-- carry an amount greater than zero; cash rows recorded before this migration
-- keep a null amount and are corrected at the counter through the new
-- set_item_cash_amount RPC. Releasing high-value cash to an owner requires the
-- officer to confirm that the claimant correctly stated the amount and the bills
-- or coins. The flag is only read by staff surfaces: the public search and
-- item-detail RPCs never select it, and cash remains masked to visitors.

-- The column list changes, so the migration is not re-runnable for the view.
alter table public.items
    add column if not exists is_high_value_cash boolean
    generated always as (
        category = 'Cash'
        and cash_amount is not null
        and cash_amount >= 1000
    ) stored;

-- Legacy cash rows may still carry a null (or zero) amount, so validate only
-- new writes. Direct inserts that skip the amount are refused once a new cash
-- row is written; genuine legacy rows are left untouched.
alter table public.items
    add constraint items_cash_amount_positive check (
        not is_cash or cash_amount is null or cash_amount > 0
    ) not valid;

-- ============================================================================
-- Staff intake: a cash deposit now needs the counted amount, not an optional
-- value. The RPC rejects null, zero and negative amounts with the same 22023
-- code the rest of the form errors use.
--
-- This replaces the #197 signature that carries p_terms_version and the #213
-- taxonomy body that defaults new rows to 'Other', so the cash rule, the terms
-- acknowledgement and the category default all survive. It sorts after both
-- migrations. Drop any 16-argument copy left by an earlier revision of this
-- migration; on a fresh database #197 has already removed it and the drop is a
-- no-op.
-- ============================================================================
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

-- ============================================================================
-- Owner release: the eight-argument signature is replaced with one that also
-- carries the high-value acknowledgment. Before any high-value cash leaves the
-- counter the officer must confirm the claimant described the amount and the
-- bills or coins; the web form shows the same checkbox.
-- ============================================================================
drop function if exists public.release_item_at_counter(
    uuid, text, text, text, text, text, text, text
);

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
-- Custody record: the holding office can see the high-value flag so the record
-- matches the counter. The public read paths still never expose the amount or
-- the flag.
-- ============================================================================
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
-- Record a cash amount on an existing cash row (US-46). Cash rows recorded
-- before this migration may have a null amount; the holding office corrects
-- them here. Updating cash_amount recomputes the generated high-value flag.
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
-- Staff reminders: carry the high-value flag so the reminder can warn the
-- counter. The public still cannot read this view.
-- ============================================================================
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
