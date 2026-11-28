-- ============================================================================
-- US-34 (#103): release a held cash reward to the finder.
--
-- Civil Code Art. 719 gives the finder the whole amount once the owner has not
-- claimed the cash within six months. This migration adds the terminal payout
-- state and its audit columns, plus the RPC the counter uses to record it.
--
-- 'paid_to_finder' is deliberately a status of its own, not 'released': the
-- cash went to the finder rather than back to an owner, and every public and
-- staff read path already keys off the status. Public search keeps excluding
-- terminal rows by name, the held list and the US-28 reminders keep asking for
-- status = 'held', and both therefore drop a paid-out item without extra code.
--
-- No share, fee or deduction is taken: finder_payout_amount is the full held
-- cash_amount (Art. 719). The office never receives the owner's 1/10th reward
-- here either; that is recorded by the owner-claim path (Art. 720).
-- ============================================================================

-- 1. Terminal payout status -------------------------------------------------
-- The constraint was created inline with the table, so it carries the
-- generated name and has to be dropped before the list changes.
alter table public.items
    drop constraint if exists items_status_check;

alter table public.items
    add constraint items_status_check check (
        -- 'held': in custody and searchable
        -- 'released': returned to its owner in person
        -- 'paid_to_finder': the six-month cash reward went to the finder
        -- 'transferred': endorsed out of network
        -- 'disposed': resolved / destroyed per city regulations
        status in ('held', 'released', 'paid_to_finder', 'transferred', 'disposed')
    );

-- 2. Finder payout record (Art. 719) ----------------------------------------
alter table public.items
    add column if not exists finder_payout_name text,
    add column if not exists finder_payout_id_type text,
    add column if not exists finder_payout_id_last4 text,
    add column if not exists finder_payout_receipt_no text,
    add column if not exists finder_payout_amount numeric(10, 2),
    add column if not exists finder_payout_by text
        references public.offices(id) on delete restrict,
    add column if not exists finder_payout_at timestamptz;

-- Only the last four digits are stored, never the full ID number. The regex is
-- strict: letters, spaces and five-or-more digits all fail the check.
alter table public.items
    drop constraint if exists items_finder_payout_id_last4_check;

alter table public.items
    add constraint items_finder_payout_id_last4_check
    check (finder_payout_id_last4 ~ '^[0-9]{4}$');

-- 3. Civil Code Art. 720 owner-claim record --------------------------------
-- Filled by release_item_at_counter when the owner claims cash after its
-- reward date but before the finder has been paid.
alter table public.items
    add column if not exists pending_payout_cancelled_at timestamptz,
    add column if not exists pending_payout_cancelled_by text
        references public.offices(id) on delete restrict,
    add column if not exists pending_payout_cancel_reason text,
    add column if not exists one_tenth_reward_amount numeric(10, 2),
    add column if not exists one_tenth_reward_receipt_no text;

-- 4. Keep the payout record staff-only -------------------------------------
-- The public already reads items through SECURITY DEFINER projections only.
-- State the write privileges explicitly so a future policy cannot open the
-- table with the payout and finder columns in reach of the anon key.
revoke all on table public.items from anon;
revoke insert, update, delete on table public.items from public;

grant select on table public.items to authenticated;
grant select on table public.items to service_role;

-- 5. RPC: RELEASE THE CASH REWARD TO THE FINDER ----------------------------
create or replace function public.release_cash_reward_to_finder(
    p_item_id uuid,
    p_finder_name text,
    p_id_type text,
    p_id_last4 text,
    p_receipt_number text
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

revoke all on function public.release_cash_reward_to_finder(uuid, text, text, text, text)
    from public, anon;
grant execute on function public.release_cash_reward_to_finder(uuid, text, text, text, text)
    to authenticated;
