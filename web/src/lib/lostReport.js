import { supabase } from './supabase.js';
import {
  embedImageOrNull,
  embedItemText,
  embedText,
  MAX_EMBED_TEXT_LENGTH,
  SearchError,
} from './aiService.js';
import { combineEmbeddings } from './searchItems.js';

/*
 * Public lost-item reporting (no account required).
 *
 * A report is stored with a 512-dim legacy embedding so staff intake can match
 * it against items as they are logged, plus the per-modality vectors that
 * reverse matching now scores (issue #151): a 384-dim BGE text embedding and a
 * 512-dim CLIP image embedding when a photo is supplied. The description is
 * required; a photo is optional. Photos are NOT uploaded or stored — there is
 * no Storage bucket yet — so image_url is always inserted as null. If the photo
 * cannot be embedded, the report still goes through on text alone (see
 * embedImageOrNull in aiService).
 *
 * The row is written through the submit_lost_report RPC rather than a table
 * insert. lost_reports has an INSERT policy for anon but no SELECT policy
 * (contact_info is PII and close_key is a bearer secret), so a plain insert
 * could never return the generated ref_code. The RPC is SECURITY DEFINER and
 * returns the receipt — ref_code and the private close_key — exactly once.
 */

/**
 * The single message the public sees for a missing key, a wrong key, or a
 * ref_code that does not exist. Keeping it here (and using it for every
 * report-level failure) is what stops the close page becoming a ref_code
 * oracle (AC 3).
 */
export const CLOSE_REPORT_NOT_FOUND_MESSAGE =
  'Report not found or invalid close link.';

/**
 * A genuine outage must not look like a bad link: an unreachable database or a
 * 5xx is something the citizen can retry, and saying "invalid close link"
 * would make them throw the receipt away.
 */
export const CLOSE_REPORT_RETRY_MESSAGE =
  'Unable to reach the server right now. Please try again.';

/** PostgREST reports both a wrong key and an unknown ref_code as P0002. */
const NOT_FOUND_ERROR_CODE = 'P0002';

/** code: 'not-found' | 'network' | 'validation' | 'db' */
export class LostReportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LostReportError';
    this.code = code;
  }
}

/** The one row a table-returning RPC resolves to, whether wrapped or not. */
function receiptRow(data) {
  return Array.isArray(data) ? (data[0] ?? null) : (data ?? null);
}

/** Awaits an RPC builder without letting a fetch failure escape as a TypeError. */
async function runRpc(query) {
  try {
    return await query;
  } catch (thrown) {
    if (thrown?.name === 'AbortError') throw thrown;
    return { data: null, error: thrown ?? new Error('network failure') };
  }
}

/** The private link a citizen keeps after filing a lost report. */
export function buildCloseLink({
  refCode,
  closeKey,
  origin = window.location.origin,
}) {
  const ref = encodeURIComponent(String(refCode ?? '').trim());
  const key = encodeURIComponent(String(closeKey ?? '').trim());
  return `${origin}/close-report?ref=${ref}&key=${key}`;
}

/**
 * Best-effort BGE text embedding: resolves to the item-text result, or null
 * when the text tower cannot help. A BGE outage must not block a public
 * submission whose legacy embedding already succeeded; a genuine cancel — the
 * caller's own signal — still propagates.
 */
async function embedItemTextOrNull(text, signal) {
  try {
    return await embedItemText(text, signal);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return null;
  }
}

/** How many days back a lost date may be. Mirrors submit_lost_report (#189). */
export const MAX_DAYS_AGO = 30;

/** Local calendar date as YYYY-MM-DD, offset by whole days (negative = past). */
function localIso(now, offsetDays) {
  const date = new Date(now.getTime());
  date.setDate(date.getDate() + offsetDays);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}

/** The selectable lost-date range, inclusive at both ends: { min, max }. */
export function lostDateWindow(now = new Date()) {
  return { min: localIso(now, -MAX_DAYS_AGO), max: localIso(now, 0) };
}

/**
 * The form's copy for a date submit_lost_report rejected (22023, "The date
 * cannot ..."), or null for any other error. The browser and the campus clock
 * can disagree on the edge days, so the server can still refuse a date the
 * form accepted (#215 review).
 */
export function lostDateRejection(error) {
  if (error?.code !== '22023') return null;
  const message = String(error.message ?? '');
  if (!message.startsWith('The date cannot')) return null;
  return /future/i.test(message)
    ? 'The date you lost it cannot be in the future.'
    : `The date you lost it cannot be more than ${MAX_DAYS_AGO} days ago.`;
}

/** An error message for an out-of-range lost date, or '' when it is allowed. */
export function lostDateError(dateLost, now = new Date()) {
  if (!dateLost) return 'Choose the date you lost it.';
  const { min, max } = lostDateWindow(now);
  if (dateLost > max) return 'The date you lost it cannot be in the future.';
  if (dateLost < min) {
    return `The date you lost it cannot be more than ${MAX_DAYS_AGO} days ago.`;
  }
  return '';
}

/**
 * Embeds the description and the optional photo concurrently, averages the
 * vectors for the legacy combined column, and stores the report with the
 * per-modality vectors reverse matching scores (issue #151).
 *
 * Resolves to { refCode, closeKey, usedPhoto }. Throws SearchError with code
 * 'ai-unreachable' | 'ai-failed' | 'ai-bad-response' | 'db'.
 */
export async function submitLostReport({
  description,
  areaRoute,
  dateLost,
  contactInfo,
  photo,
  signal,
}) {
  // A description may sit right at the embed limit; the row keeps it in full,
  // but only what /embed/text accepts is sent for matching.
  const matchingText = description.trim().slice(0, MAX_EMBED_TEXT_LENGTH);

  const [textResult, itemTextResult, photoEmbedding] = await Promise.all([
    embedText(matchingText, signal),
    embedItemTextOrNull(matchingText, signal),
    photo ? embedImageOrNull(photo, signal, { label: 'lostReport' }) : null,
  ]);

  const embedding = combineEmbeddings(
    [textResult.embedding, photoEmbedding].filter(Boolean),
  );

  let query = supabase.rpc('submit_lost_report', {
    p_description: description.trim(),
    p_area_route: areaRoute.trim(),
    p_date_lost: dateLost,
    p_contact_info: contactInfo?.trim() || null,
    p_image_url: null,
    p_embedding: embedding,
    p_text_embedding: itemTextResult?.embedding ?? null,
    p_image_embedding: photoEmbedding,
  });
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) {
    const dateCopy = lostDateRejection(error);
    if (dateCopy) throw new SearchError('date', dateCopy);
    throw new SearchError('db', error.message);
  }

  const receipt = receiptRow(data);
  if (!receipt?.ref_code || !receipt?.close_key) {
    throw new SearchError('db', 'The report receipt was incomplete.');
  }

  return {
    refCode: receipt.ref_code,
    closeKey: receipt.close_key,
    usedPhoto: Boolean(photoEmbedding),
  };
}

/**
 * Closes an open report with the private key from the receipt (AC 2).
 *
 * A blank ref or key is rejected before the RPC, and every P0002 rejection —
 * missing key, wrong key, unknown ref_code — resolves to the same message, so
 * the page cannot be used to probe which ref_codes exist (AC 3). A real
 * network/5xx failure is reported separately so an outage is not mistaken for
 * a bad link.
 *
 * Resolves to { refCode, status, closedAt }. Throws LostReportError
 * 'not-found' | 'network'.
 */
export async function closeLostReport({ refCode, closeKey, signal }) {
  const normalizedRef = String(refCode ?? '')
    .trim()
    .toUpperCase();
  const normalizedKey = String(closeKey ?? '').trim();

  if (!normalizedRef || !normalizedKey) {
    throw new LostReportError('not-found', CLOSE_REPORT_NOT_FOUND_MESSAGE);
  }

  let query = supabase.rpc('close_lost_report_by_key', {
    p_ref_code: normalizedRef,
    p_close_key: normalizedKey,
  });
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await runRpc(query);
  if (error) {
    if (error.code === NOT_FOUND_ERROR_CODE) {
      throw new LostReportError('not-found', CLOSE_REPORT_NOT_FOUND_MESSAGE);
    }
    throw new LostReportError('network', CLOSE_REPORT_RETRY_MESSAGE);
  }

  const row = receiptRow(data);
  if (!row?.ref_code) {
    throw new LostReportError('not-found', CLOSE_REPORT_NOT_FOUND_MESSAGE);
  }

  return {
    refCode: row.ref_code,
    status: row.status,
    closedAt: row.closed_at ?? null,
  };
}

/**
 * Staff counter lookup by ref_code (AC 4). Never requests close_key, and the
 * RPC projects no contact details either. Resolves to a report summary, or
 * null when no report matches.
 */
export async function staffLookupLostReport({ refCode, signal }) {
  const normalizedRef = String(refCode ?? '')
    .trim()
    .toUpperCase();
  if (!normalizedRef) return null;

  let query = supabase.rpc('staff_lookup_lost_report', {
    p_ref_code: normalizedRef,
  });
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await runRpc(query);
  if (error) {
    throw new LostReportError(
      'db',
      'We could not look up that report right now.',
    );
  }

  const row = receiptRow(data);
  if (!row) return null;

  return {
    refCode: row.ref_code,
    description: row.description,
    areaRoute: row.area_route,
    dateLost: row.date_lost,
    status: row.status,
  };
}

/** One queue row, narrowed to the fields the panel renders (US-44). */
function mapOpenLostReport(row) {
  return {
    id: row.id,
    refCode: row.ref_code,
    description: row.description,
    imageUrl: row.image_url ?? null,
    areaRoute: row.area_route,
    dateLost: row.date_lost,
    filedAt: row.created_at ?? null,
  };
}

/**
 * The citywide queue of still-open lost reports (US-44). Every active office
 * sees the same list, so a report filed near one counter can be closed at
 * another. The RPC projects no contact details and no close key; the mapping
 * narrows a stale over-sharing response to the rendered fields anyway.
 *
 * Resolves to an array of
 * { id, refCode, description, imageUrl, areaRoute, dateLost, filedAt }.
 */
export async function fetchOpenLostReports({ signal } = {}) {
  let query = supabase.rpc('staff_list_open_lost_reports');
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await runRpc(query);
  if (error) {
    throw new LostReportError(
      'db',
      'We could not load open lost reports right now.',
    );
  }

  return (Array.isArray(data) ? data : []).map(mapOpenLostReport);
}

/**
 * The reasons a counter may record when closing an open report (US-44), in the
 * order the panel shows them.
 */
export const LOST_REPORT_CLOSE_REASONS = [
  { id: 'claimed', label: 'Owner claimed it' },
  { id: 'invalid', label: 'Invalid or spam' },
  { id: 'duplicate', label: 'Duplicate report' },
  { id: 'other', label: 'Other' },
];

/** Mirrors the close_note column check in the US-44 migration. */
export const CLOSE_NOTE_MAX_LENGTH = 280;

const CLOSE_REASON_IDS = LOST_REPORT_CLOSE_REASONS.map((reason) => reason.id);

/**
 * Staff counter close (AC 4). The office session is checked again inside the
 * RPC; the UI gate is not the boundary.
 *
 * Every staff closure records why the report was closed (US-44): `claimed`,
 * `invalid`, `duplicate`, or `other` with a short note. The reason is required
 * and the note is capped at the same 280 characters the column enforces.
 *
 * Resolves to { refCode, status, closedAt }.
 */
export async function staffCloseLostReport({ refCode, reason, note, signal }) {
  const normalizedRef = String(refCode ?? '')
    .trim()
    .toUpperCase();
  if (!normalizedRef) {
    throw new LostReportError(
      'validation',
      'Enter the student or visitor’s reference code.',
    );
  }

  const normalizedReason = String(reason ?? '').trim();
  if (!CLOSE_REASON_IDS.includes(normalizedReason)) {
    throw new LostReportError(
      'validation',
      'Choose why the report is closing.',
    );
  }

  const normalizedNote = String(note ?? '').trim();
  if (normalizedReason === 'other' && !normalizedNote) {
    throw new LostReportError(
      'validation',
      'Add a short note for the other reason.',
    );
  }
  if (normalizedNote.length > CLOSE_NOTE_MAX_LENGTH) {
    throw new LostReportError(
      'validation',
      `Keep the note under ${CLOSE_NOTE_MAX_LENGTH} characters.`,
    );
  }

  let query = supabase.rpc('staff_close_lost_report', {
    p_ref_code: normalizedRef,
    p_reason: normalizedReason,
    p_note: normalizedNote || null,
  });
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await runRpc(query);
  if (error) {
    if (
      error.code === NOT_FOUND_ERROR_CODE ||
      /no lost report found/i.test(error.message ?? '')
    ) {
      throw new LostReportError(
        'not-found',
        'No lost report found for that reference code.',
      );
    }
    throw new LostReportError(
      'db',
      'We could not close that report right now.',
    );
  }

  const row = receiptRow(data);
  if (!row?.ref_code) {
    throw new LostReportError(
      'db',
      'We could not close that report right now.',
    );
  }

  return {
    refCode: row.ref_code,
    status: row.status,
    closedAt: row.closed_at ?? null,
  };
}
