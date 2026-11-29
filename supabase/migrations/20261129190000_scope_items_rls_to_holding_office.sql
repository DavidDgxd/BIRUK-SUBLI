-- #163: scope the items RLS policy to the holding office.
--
-- "Staff have full access to items" was `for all to authenticated using (true)`,
-- so any signed-in session (any office, or the central admin) could read every
-- column of every item, whichever office held it: other offices' payout and
-- claimant records, cash amounts, finder contacts, storage locations and the
-- staff-only description. Because the policy covered every command with no
-- WITH CHECK, any write privilege `authenticated` still held would have let it
-- edit those rows too.
--
-- After this migration:
--
--   * An office session can SELECT only the items it currently holds, and only
--     while its office row is active. Its own closed items (released, paid to
--     finder) stay readable; an item transferred away is no longer its own.
--   * The central admin has no office row, so it reads no rows directly. Every
--     admin page already reads through SECURITY DEFINER RPCs
--     (get_usage_report, list_office_logins, ...), which this does not change.
--   * `authenticated` keeps SELECT only. Every write already goes through a
--     SECURITY DEFINER RPC (submit_staff_custody, release_item_at_counter,
--     release_cash_reward_to_finder, transfer_item_custody), which run as their
--     owner and are unaffected. The service-role scripts bypass RLS.
--
-- The two direct readers, listHeldItems and fetchCashHolding, and the
-- security-invoker staff_reminders_view all read the caller's own office, so
-- their results do not change.

drop policy if exists "Staff have full access to items" on public.items;
drop policy if exists "Offices read the items they hold" on public.items;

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

-- Supabase grants every privilege on new public tables to authenticated by
-- default, and revoking from `public` does not remove a direct grant. Reset to
-- SELECT only, explicitly.
revoke all on table public.items from authenticated;
grant select on table public.items to authenticated;
