-- #158 (US-34 follow-up): let the holding office read a closed item's record.
--
-- After a finder payout or an owner release, get_item_public drops the item
-- (the public view stays a 404), and no staff page read the record back, so the
-- payout receipt and the Art. 720 owner-claim record were stored but could not
-- be viewed after a reload.
--
-- get_item_custody_record returns that record to the office holding the item,
-- and to no one else. The items RLS policy lets any signed-in office SELECT
-- every row, so the office check has to live here, on the server, not in the
-- page. Rules:
--
--   * The caller must be signed in as an active office. The central admin and
--     signed-out callers get 42501.
--   * Another office gets 42501 too. A missing id, or an item still held,
--     transferred or disposed, returns no row.
--   * ID numbers come back as their last four characters only, matching the
--     receipt the counter showed when the payout was recorded.
--
-- Nothing here is granted to anon, and get_item_public is unchanged.

create or replace function public.get_item_custody_record(p_item_id uuid)
returns table (
    id uuid,
    ref_code text,
    title text,
    category text,
    status text,
    holding_office_name text,
    -- Finder payout (Civil Code Art. 719)
    finder_payout_name text,
    finder_payout_id_type text,
    finder_payout_id_last4 text,
    finder_payout_receipt_no text,
    finder_payout_amount numeric,
    finder_payout_office_name text,
    finder_payout_at timestamptz,
    -- Release to the owner
    claimant_name text,
    claimant_id_last4 text,
    releasing_office_name text,
    released_at timestamptz,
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
            i.finder_payout_name,
            i.finder_payout_id_type,
            i.finder_payout_id_last4,
            i.finder_payout_receipt_no,
            i.finder_payout_amount,
            payer.name,
            i.finder_payout_at,
            i.claimant_name,
            nullif(right(btrim(coalesce(i.claimant_id_ref, '')), 4), ''),
            releaser.name,
            i.released_at,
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
