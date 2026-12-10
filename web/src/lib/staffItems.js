import { supabase } from './supabase.js';
import { manilaToday } from './cashReward.js';

/** code: 'db' */
export class StaffItemsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StaffItemsError';
    this.code = code;
  }
}

/** Lost-report reference codes are issued as LR-0001, LR-0002, … */
const LOST_REPORT_CODE_PATTERN = /^LR-\d{4,}$/i;

/** Trim and collapse runs of whitespace so a pasted query still matches. */
function normalizeSearchText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * True when a dashboard query is a complete lost-report reference code.
 * Partial codes are not looked up: the RPC has no prefix search, and asking on
 * every keystroke would turn the search box into a ref-code oracle.
 */
export function isLostReportCode(value) {
  return LOST_REPORT_CODE_PATTERN.test(normalizeSearchText(value));
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A YYYY-MM-DD day, or '' for anything else (an empty or partial input). */
function calendarDay(value) {
  const text = String(value ?? '').trim();
  return DAY.test(text) ? text : '';
}

/**
 * Checks a "Received from" / "Received to" pair against today's Asia/Manila
 * date (#239). Returns null when the pair can be applied, otherwise
 * `{ field: 'from' | 'to' | 'range', message }` naming the input to mark.
 * Either end may be empty: one date alone is an open-ended range.
 */
export function receivedRangeError(
  { from, to } = {},
  today = manilaToday(),
) {
  const start = calendarDay(from);
  const end = calendarDay(to);

  if (start && start > today) {
    return {
      field: 'from',
      message: 'The “Received from” date cannot be in the future.',
    };
  }
  if (end && end > today) {
    return {
      field: 'to',
      message: 'The “Received to” date cannot be in the future.',
    };
  }
  if (start && end && end < start) {
    return {
      field: 'range',
      message: 'The “Received to” date must be on or after “Received from”.',
    };
  }
  return null;
}

/**
 * Client-side filter for the office-scoped held-items list (US-42).
 *
 * Only fields the counter uses to identify an item are matched — title,
 * reference code and category. The staff-only `description` (verification
 * notes) and `storage_location` are shown on the row but never used as search
 * keys, so typing a private mark cannot confirm that an item exists. Matching
 * is case-insensitive and ignores leading, trailing or repeated whitespace.
 *
 * `received` optionally narrows the list to items whose `date_received` falls
 * between `from` and `to`, both inclusive (#239). Validate the pair with
 * receivedRangeError() first; an empty end leaves that side open.
 *
 * `highValueOnly` narrows the list to the US-46 flag, so the counter can pull
 * up the cash that needs the locked cabinet or the release acknowledgment.
 */
export function filterHeldItems(
  items,
  query,
  received = {},
  highValueOnly = false,
) {
  const rows = Array.isArray(items) ? items : [];
  const needle = normalizeSearchText(query).toLowerCase();
  const from = calendarDay(received?.from);
  const to = calendarDay(received?.to);
  if (!needle && !from && !to && !highValueOnly) return rows;

  return rows.filter((item) => {
    if (highValueOnly && item?.is_high_value_cash !== true) return false;
    if (from || to) {
      const day = String(item?.date_received ?? '').slice(0, 10);
      if (!DAY.test(day)) return false;
      if (from && day < from) return false;
      if (to && day > to) return false;
    }
    if (!needle) return true;

    const haystack = normalizeSearchText(
      [item?.title, item?.ref_code, item?.category].filter(Boolean).join(' '),
    ).toLowerCase();
    return haystack.includes(needle);
  });
}

/**
 * Every item currently held by one office (US-31). Staff sessions can read the
 * items table directly; anonymous visitors cannot, so this list stays behind
 * the counter gate. Storage location and the private verification notes
 * (`description`, #205) are deliberately included because this is the
 * officer's own working view, not the public catalogue. Neither field is a
 * search key (US-42), and the query never asks for contact details or close
 * keys.
 */
export async function listHeldItems({ officeId, signal }) {
  let query = supabase
    .from('items')
    .select(
      'id, ref_code, title, category, date_received, storage_location, description, is_cash, cash_amount, is_high_value_cash',
    )
    .eq('holding_office_id', officeId)
    .eq('status', 'held')
    .order('date_received', { ascending: false })
    .order('ref_code', { ascending: false });

  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) throw new StaffItemsError('db', error.message);

  return data ?? [];
}

/**
 * The private verification notes for one item (#205), or null when none were
 * recorded. Staff check a claimant's description against them before release.
 *
 * Only the office holding the item can read them: the items RLS policy (#163)
 * returns no row to another office, the central admin or a signed-out visitor,
 * so they get null too. get_item_public never returns the notes.
 */
export async function fetchPrivateNotes(itemId, signal) {
  let query = supabase
    .from('items')
    .select('description')
    .eq('id', itemId)
    .maybeSingle();

  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) throw new StaffItemsError('db', error.message);

  const notes = data?.description?.trim();
  return notes ? notes : null;
}
