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
 * Only fields already present in the staff projection are matched — title,
 * reference code and category. The staff-only `description` (verification
 * notes) and `storage_location` are neither selected nor used as search keys,
 * so typing a private mark cannot confirm that an item exists. Matching is
 * case-insensitive and ignores leading, trailing or repeated whitespace.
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
 * the counter gate. The projection carries only the fields the counter needs
 * to identify an item (US-42): no private verification notes, storage notes,
 * contact details or close keys.
 */
export async function listHeldItems({ officeId, signal }) {
  let query = supabase
    .from('items')
    .select('id, ref_code, title, category, date_received')
    .eq('holding_office_id', officeId)
    .eq('status', 'held')
    .order('date_received', { ascending: false })
    .order('ref_code', { ascending: false });

  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) throw new StaffItemsError('db', error.message);

  return data ?? [];
}
