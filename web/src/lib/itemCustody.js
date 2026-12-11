import { supabase } from './supabase.js';

/** code: 'forbidden' | 'db' */
export class ItemCustodyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ItemCustodyError';
    this.code = code;
  }
}

/*
 * The holding office's own record of a closed item (#158, US-34).
 *
 * After a finder payout or an owner release, get_item_public drops the item,
 * so /items/:id is a 404 for the public. get_item_custody_record returns the
 * payout receipt or owner-claim record, but only to the office holding the
 * item: the office check runs on the server, because the items RLS policy
 * lets any signed-in office select every row. Another office, the central
 * admin and signed-out visitors get 42501, which the page shows as a 404.
 */

function amount(value) {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Maps the RPC row onto the receipt shapes the item page renders. */
export function mapCustodyRecord(row) {
  if (!row) return null;
  const payout = row.finder_payout_at
    ? {
        finderName: row.finder_payout_name ?? '',
        idType: row.finder_payout_id_type ?? '',
        idLast4: row.finder_payout_id_last4 ?? '',
        receiptNumber: row.finder_payout_receipt_no ?? '',
        amount: amount(row.finder_payout_amount),
        staff: row.finder_payout_office_name ?? null,
        paidOutByName: row.finder_payout_by_name ?? null,
        at: row.finder_payout_at,
      }
    : null;
  const release = row.released_at
    ? {
        claimantName: row.claimant_name ?? '',
        idLast4: row.claimant_id_last4 ?? '',
        staff: row.releasing_office_name ?? null,
        handlerName: row.released_by_name ?? null,
        at: row.released_at,
      }
    : null;
  const ownerClaim = row.pending_payout_cancelled_at
    ? {
        reason: row.pending_payout_cancel_reason ?? '',
        rewardAmount: amount(row.one_tenth_reward_amount),
        receiptNumber: row.one_tenth_reward_receipt_no ?? '',
        staff: row.pending_payout_cancelled_office_name ?? null,
        at: row.pending_payout_cancelled_at,
      }
    : null;

  return {
    id: row.id,
    refCode: row.ref_code,
    title: row.title,
    category: row.category,
    status: row.status,
    isHighValueCash: row.is_high_value_cash === true,
    holdingOfficeName: row.holding_office_name,
    receivedByName: row.received_by_name ?? null,
    payout,
    release,
    ownerClaim,
  };
}

/**
 * Resolves to the custody record, or null when the item is not a paid-out or
 * released item. Rejects with code 'forbidden' when this session may not read
 * it, so the caller can treat that exactly like a missing item.
 */
export async function fetchCustodyRecord(itemId, signal) {
  let query = supabase.rpc('get_item_custody_record', { p_item_id: itemId });
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) {
    throw new ItemCustodyError(
      error.code === '42501' ? 'forbidden' : 'db',
      error.message,
    );
  }
  return mapCustodyRecord(Array.isArray(data) ? data[0] : data);
}
