import { supabase } from './supabase.js';
import {
  MAX_VERIFICATION_NOTES_LENGTH,
  truncateAtWordBoundary,
} from './captionSuggestion.js';

/** code: 'db' */
export class FoundReportsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FoundReportsError';
    this.code = code;
  }
}

const PENDING_COLUMNS = [
  'id',
  'ref_code',
  'short_note',
  'found_location',
  'found_date',
  'finder_contact',
  'image_url',
  'created_at',
].join(', ');

export const PENDING_REPORT_PAGE_SIZE = 20;

/**
 * Self-reports waiting for the finder to hand the item in at a counter (US-10).
 *
 * The public form writes these rows through submit_found_report, but only a
 * signed-in staff session can read them: finder_contact is staff-visible PII
 * and found_reports has no public SELECT policy. The list is citywide because
 * the finder may drop the item at any participating office.
 */
export async function listPendingFoundReports({
  signal,
  offset = 0,
  limit = PENDING_REPORT_PAGE_SIZE,
} = {}) {
  const from = Math.max(0, offset);
  const size = Math.max(1, limit);

  let query = supabase
    .from('found_reports')
    .select(PENDING_COLUMNS, { count: 'exact' })
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .order('ref_code', { ascending: true })
    .range(from, from + size - 1);

  if (signal) query = query.abortSignal(signal);

  const { data, error, count } = await query;
  if (error) throw new FoundReportsError('db', error.message);

  return {
    reports: data ?? [],
    total: count ?? data?.length ?? 0,
  };
}

/**
 * The fields the intake form can copy from a self-report.
 *
 * A self-report has one short note rather than separate public/private copy, so
 * the note seeds both the public title (trimmed to fit) and the private
 * verification notes. The officer reviews and edits both before confirming.
 *
 * The notes seed is capped at MAX_VERIFICATION_NOTES_LENGTH (issue 202) so a note
 * longer than the intake limit never arrives in the textarea over the cap.
 */
export function intakePrefillFromReport(report) {
  const note = String(report?.short_note ?? '').trim();

  return {
    title: titleFromNote(note),
    description: truncateAtWordBoundary(note, MAX_VERIFICATION_NOTES_LENGTH),
    finderContact: String(report?.finder_contact ?? '').trim(),
    photoUrl: report?.image_url ?? '',
    refCode: report?.ref_code ?? '',
    reportId: report?.id ?? null,
  };
}

function titleFromNote(note) {
  const clean = note.replace(/\s+/g, ' ');
  if (clean.length <= 120) return clean;

  const cut = clean.slice(0, 117);
  const boundary = cut.lastIndexOf(' ');
  return `${(boundary > 80 ? cut.slice(0, boundary) : cut).trimEnd()}…`;
}
