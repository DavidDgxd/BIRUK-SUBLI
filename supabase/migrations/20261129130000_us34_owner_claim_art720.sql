-- ============================================================================
-- US-34 (#103): owner claims past-due cash before the finder payout.
--
-- An owner can still appear after the six-month reward date but before the
-- finder collects. Civil Code Art. 720 lets the owner keep the cash provided
-- the finder receives one-tenth of the amount, so the counter must record that
-- reward and say why the pending finder payout was cancelled.
--
-- release_item_at_counter gains three optional parameters. Ordinary releases
-- (non-cash, or cash still inside its six months) behave exactly as before.
-- ============================================================================

-- The parameter list changes, so the old five-argument overload is dropped;
-- PostgREST cannot resolve two overloads that share the same named arguments.
drop function if exists public.release_item_at_counter(uuid, text, text, text, text);

create or replace function public.release_item_at_counter(
    p_item_id uuid,
    p_releasing_office_id text,
    p_claimant_name text,
    p_claimant_id_ref text,
    p_release_notes text default null,
    p_cancel_reason text default null,
    p_one_tenth_reward_receipt_no text default null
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
    uuid, text, text, text, text, text, text
) from public, anon;
grant execute on function public.release_item_at_counter(
    uuid, text, text, text, text, text, text
) to authenticated;
