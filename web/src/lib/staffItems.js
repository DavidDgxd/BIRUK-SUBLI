import { supabase } from './supabase.js';

/** code: 'db' */
export class StaffItemsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StaffItemsError';
    this.code = code;
  }
}

/**
 * Every item currently held by one office (US-31). Staff sessions can read the
 * items table directly; anonymous visitors cannot, so this list stays behind
 * the counter gate. Storage location and the private verification notes
 * (`description`, #205) are deliberately included because this is the
 * officer's own working view, not the public catalogue.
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
