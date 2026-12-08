import { supabase } from './supabase.js';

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

/**
 * Client-side filter for the office-scoped held-items list (US-42).
 *
 * Only fields the counter uses to identify an item are matched — title,
 * reference code and category. The staff-only `description` (verification
 * notes) and `storage_location` are shown on the row but never used as search
 * keys, so typing a private mark cannot confirm that an item exists. Matching
 * is case-insensitive and ignores leading, trailing or repeated whitespace.
 */
export function filterHeldItems(items, query) {
  const rows = Array.isArray(items) ? items : [];
  const needle = normalizeSearchText(query).toLowerCase();
  if (!needle) return rows;

  return rows.filter((item) => {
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
      'id, ref_code, title, category, date_received, storage_location, description',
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
