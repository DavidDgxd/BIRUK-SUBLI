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
 * required; a photo and a time of day (issue #188, p_time_lost) are optional.
 * Photos are NOT uploaded or stored — there is
 * no Storage bucket yet — so image_url is always inserted as null. If the photo
 * cannot be embedded, the report still goes through on text alone (see
 * embedImageOrNull in aiService).
 *
 * The row is written through the submit_lost_report RPC rather than a table
 * insert. lost_reports has an INSERT policy for anon but no SELECT policy
 * (contact_info is PII), so a plain insert could never return the generated
 * ref_code. The RPC is SECURITY DEFINER and returns only the reference code.
 *
 * There is no public close link or close key (issue #193): a citizen closes a
 * report by quoting the ref_code to staff, who close it through the counter
 * lookup. Closure is staff-only.
 */

/** PostgREST reports a missing staff lookup target as P0002. */
const NOT_FOUND_ERROR_CODE = 'P0002';

/** code: 'not-found' | 'validation' | 'db' */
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

/**
 * Embeds the description and the optional photo concurrently, averages the
 * vectors for the legacy combined column, and stores the report with the
 * per-modality vectors reverse matching scores (issue #151).
 *
 * Resolves to { refCode, usedPhoto }. Throws SearchError with code
 * 'ai-unreachable' | 'ai-failed' | 'ai-bad-response' | 'db'.
 */
export async function submitLostReport({
  description,
  areaRoute,
  dateLost,
  timeLost,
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

  const params = {
    p_description: description.trim(),
    p_area_route: areaRoute.trim(),
    p_date_lost: dateLost,
    p_contact_info: contactInfo?.trim() || null,
    p_image_url: null,
    p_embedding: embedding,
    p_text_embedding: itemTextResult?.embedding ?? null,
    p_image_embedding: photoEmbedding,
  };
  // The time is optional (issue #188): only send it when the citizen gave one,
  // so the database stores null instead of an empty string Postgres rejects.
  const cleanTime = String(timeLost ?? '').trim();
  if (cleanTime) params.p_time_lost = cleanTime;

  let query = supabase.rpc('submit_lost_report', params);
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) throw new SearchError('db', error.message);

  const receipt = receiptRow(data);
  if (!receipt?.ref_code) {
    throw new SearchError('db', 'The report receipt was incomplete.');
  }

  return {
    refCode: receipt.ref_code,
    usedPhoto: Boolean(photoEmbedding),
  };
}

/**
 * Staff counter lookup by ref_code. The RPC projects no contact details and no
 * close key. Resolves to a report summary, or null when no report matches.
 */
export async function staffLookupLostReport({ refCode, signal }) {
  const normalizedRef = String(refCode ?? '').trim().toUpperCase();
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
    timeLost: row.time_lost ?? null,
    status: row.status,
  };
}

/**
 * Staff counter close — the only closure path (issue #193). The office session
 * is checked again inside the RPC; the UI gate is not the boundary.
 *
 * Resolves to { refCode, status, closedAt }.
 */
export async function staffCloseLostReport({ refCode, signal }) {
  const normalizedRef = String(refCode ?? '').trim().toUpperCase();
  if (!normalizedRef) {
    throw new LostReportError(
      'validation',
      'Enter the citizen’s reference code.',
    );
  }

  let query = supabase.rpc('staff_close_lost_report', {
    p_ref_code: normalizedRef,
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
