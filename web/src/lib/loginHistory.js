import { csvCell } from './csv.js';
import { supabase } from './supabase.js';

/** code: 'forbidden' | 'db' */
export class LoginHistoryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LoginHistoryError';
    this.code = code;
  }
}

/*
 * Login history (US-37).
 *
 * Two calls: append an attempt from the sign-in form, and read the log back for
 * the central admin. The table itself has no client privileges — both RPCs are
 * SECURITY DEFINER — so this module is the whole browser surface.
 *
 * `recordLoginAttempt` is deliberately best-effort. An audit write that fails
 * must never keep an officer out of the counter, so every failure is swallowed
 * and reported as a boolean the caller is free to ignore.
 */

/** Matches the RPC's own truncation, so the payload is bounded before it ships. */
const MAX_TEXT = 200;
const MAX_DEVICE_LABEL = 120;

const ROLE_LABELS = {
  office_staff: 'Office staff',
  central_admin: 'Central admin',
  unknown: 'Unknown',
};

const STATUS_LABELS = { success: 'Success', failed: 'Failed' };

/**
 * Coarse reasons the UI understands. `inactive_office` is raised on this side
 * only: an unlinked or suspended account authenticated successfully, so naming
 * it cannot confirm whether an email address exists.
 */
const FAILURE_LABELS = {
  invalid_credentials: 'Invalid credentials',
  inactive_office: 'Inactive office',
  auth_error: 'Sign-in error',
};

/** Trims and bounds a free-text field before it leaves the browser. */
function clip(value, max = MAX_TEXT) {
  return String(value ?? '').trim().slice(0, max);
}

/** Ordered most specific first: Edge and Opera also claim Chrome and Safari. */
const BROWSERS = [
  ['Edg', 'Edge'],
  ['OPR', 'Opera'],
  ['SamsungBrowser', 'Samsung Internet'],
  ['CriOS', 'Chrome'],
  ['FxiOS', 'Firefox'],
  ['Chrome', 'Chrome'],
  ['Firefox', 'Firefox'],
  ['Safari', 'Safari'],
];

/** Android comes before Linux, iPhone/iPad before macOS, for the same reason. */
const SYSTEMS = [
  ['Windows', 'Windows'],
  ['CrOS', 'ChromeOS'],
  ['Android', 'Android'],
  ['iPhone', 'iOS'],
  ['iPad', 'iOS'],
  ['iPod', 'iOS'],
  ['Mac OS X', 'macOS'],
  ['Linux', 'Linux'],
];

function firstMatch(source, table) {
  const hit = table.find(([marker]) => source.includes(marker));
  return hit ? hit[1] : '';
}

/**
 * "Chrome on Windows", "Safari on iOS", or a short slice of the raw string when
 * neither half is recognisable. The raw user-agent is never sent unsliced.
 */
export function describeDevice(userAgent) {
  const source =
    userAgent ??
    (typeof navigator === 'undefined' ? '' : navigator.userAgent ?? '');
  const value = String(source ?? '').trim();
  if (!value) return '';

  const browser = firstMatch(value, BROWSERS);
  const system = firstMatch(value, SYSTEMS);
  if (browser && system) return `${browser} on ${system}`;
  if (browser || system) return browser || system;
  return value.slice(0, MAX_DEVICE_LABEL);
}

/**
 * Turns a sign-in error into the coarse reason the log stores. Anything that is
 * not a credential mismatch or a signed-in-but-inactive account becomes
 * `auth_error`, so an unexpected failure never describes its cause.
 */
export function coarseFailureReason(error) {
  const code = error?.code ?? '';
  if (code === 'credentials') return 'invalid_credentials';
  if (code === 'suspended' || code === 'unlinked') return 'inactive_office';

  const message = String(error?.message ?? '');
  if (/invalid login credentials|do not match a site login/i.test(message)) {
    return 'invalid_credentials';
  }
  return 'auth_error';
}

/**
 * Appends one attempt to the server-side log. Resolves to true when the write
 * landed and false for any failure; it never throws, so a caller can await it
 * on the sign-in path without risking the user's session.
 */
export async function recordLoginAttempt({
  account,
  status = 'success',
  failureReason = null,
  deviceInfo,
} = {}) {
  const succeeded = status === 'success';

  try {
    const { error } = await supabase.rpc('record_login_attempt', {
      p_account: clip(account),
      p_status: succeeded ? 'success' : 'failed',
      p_failure_reason: succeeded
        ? null
        : clip(failureReason) || 'auth_error',
      p_device_info: clip(deviceInfo ?? describeDevice()),
    });
    if (error) throw error;
    return true;
  } catch (error) {
    if (import.meta.env.DEV) console.warn('[loginHistory]', error);
    return false;
  }
}

/* The campus calendar is Asia/Manila (UTC+8), never the browser timezone. */
const MANILA_OFFSET = '+08:00';
const MANILA_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
});

/** The Asia/Manila calendar day (YYYY-MM-DD) for a date or timestamp. */
export function manilaCalendarDay(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : MANILA_DATE.format(parsed);
}

// The two locales differ on purpose. MANILA_DATE uses en-CA only because it
// formats a day as YYYY-MM-DD, which the date filters compare as text. This
// one is shown to people, so it uses the Philippine convention: en-PH gives
// "Nov 29, 2026, 02:05 PM" where en-CA would give "02:05 p.m.".
const MANILA_TIME = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/**
 * A timestamp on the Asia/Manila clock, so a row always sits on the same
 * campus day the date filters use, whatever the browser's timezone.
 */
export function formatManilaTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : MANILA_TIME.format(date);
}

/** A date input value as the start or end of that Manila day, in UTC ISO. */
export function manilaDateBoundary(value, endOfDay) {
  const day = manilaCalendarDay(value);
  if (!day) return null;
  const clock = endOfDay ? 'T23:59:59.999' : 'T00:00:00.000';
  const date = new Date(`${day}${clock}${MANILA_OFFSET}`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Maps a row onto the labels the admin table renders. */
export function mapLoginHistoryRow(row) {
  const role = row.role ?? 'unknown';
  const status = row.status ?? 'failed';
  const failureReason = row.failure_reason ?? null;

  return {
    id: row.id,
    occurredAt: row.occurred_at,
    accountLabel: row.account_label || 'Unknown account',
    officeId: row.office_id ?? null,
    role,
    roleLabel: ROLE_LABELS[role] ?? ROLE_LABELS.unknown,
    status,
    statusLabel: STATUS_LABELS[status] ?? STATUS_LABELS.failed,
    failureReason,
    failureLabel: failureReason
      ? FAILURE_LABELS[failureReason] ?? FAILURE_LABELS.auth_error
      : null,
    deviceInfo: row.device_info || '',
    deviceLabel: row.device_info || 'Unknown device',
  };
}

/** Ten rows per page; rows older than 30 days are dropped. */
export const LOGIN_HISTORY_PAGE_SIZE = 10;
export const LOGIN_HISTORY_RETENTION_DAYS = 30;

/** Matches the page-size ceiling in the RPC. */
const MAX_PAGE_SIZE = 100;

function normalisePageSize(pageSize) {
  const size = Math.trunc(Number(pageSize));
  if (!Number.isFinite(size) || size < 1) return LOGIN_HISTORY_PAGE_SIZE;
  return Math.min(size, MAX_PAGE_SIZE);
}

/** One-based page number to the RPC's zero-based row offset. */
export function loginHistoryOffset(page, pageSize = LOGIN_HISTORY_PAGE_SIZE) {
  const size = normalisePageSize(pageSize);
  const current = Math.max(1, Math.trunc(Number(page)) || 1);
  return (current - 1) * size;
}

/** Clamps a page to the last page that still has rows (never below 1). */
export function clampLoginHistoryPage(
  page,
  totalCount,
  pageSize = LOGIN_HISTORY_PAGE_SIZE,
) {
  const size = normalisePageSize(pageSize);
  const total = Math.max(0, Math.trunc(Number(totalCount)) || 0);
  const lastPage = Math.max(1, Math.ceil(total / size));
  const current = Math.max(1, Math.trunc(Number(page)) || 1);
  return Math.min(current, lastPage);
}

/**
 * Newest-first page of the log for the central admin. The RPC re-checks the
 * role claim, so a 42501 here means the session is not an admin session.
 *
 * Resolves to `{ rows, totalCount }`. An empty page has no total of its own, so
 * the caller keeps the last known count and clamps the page instead.
 */
export async function fetchLoginHistory(
  {
    officeId = null,
    search = null,
    status = null,
    dateFrom = null,
    dateTo = null,
    role = null,
    page = 1,
    pageSize = LOGIN_HISTORY_PAGE_SIZE,
  } = {},
  { signal } = {},
) {
  const size = normalisePageSize(pageSize);
  let query = supabase.rpc('admin_list_login_history', {
    p_office_id: officeId || null,
    p_search: clip(search) || null,
    // Only the two status values the table allows; "all" is a null filter.
    p_status: status === 'success' || status === 'failed' ? status : null,
    p_date_from: manilaDateBoundary(dateFrom, false),
    p_date_to: manilaDateBoundary(dateTo, true),
    p_limit: size,
    p_offset: loginHistoryOffset(page, size),
    // Filtered on the server so older rows are not missed beyond the page.
    p_role:
      role === 'office_staff' || role === 'central_admin' || role === 'unknown'
        ? role
        : null,
  });
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) {
    throw new LoginHistoryError(
      error.code === '42501' ? 'forbidden' : 'db',
      error.message,
    );
  }

  const raw = data ?? [];
  return {
    rows: raw.map(mapLoginHistoryRow),
    totalCount: raw.length > 0 ? Number(raw[0].total_count ?? 0) : 0,
  };
}

/** Columns the admin table already shows; never add user_id or hidden data. */
const CSV_COLUMNS = [
  ['When (UTC)', (row) => row.occurredAt],
  ['Office or account', (row) => row.accountLabel],
  ['Role', (row) => row.roleLabel],
  ['Status', (row) => row.statusLabel],
  ['Failure reason', (row) => row.failureLabel ?? ''],
  ['Device', (row) => row.deviceLabel],
];

/** CSV for the rows already on screen: visible columns only, no user ids. */
export function buildLoginHistoryCsv(rows) {
  const lines = [CSV_COLUMNS.map(([heading]) => csvCell(heading)).join(',')];
  for (const row of rows ?? []) {
    lines.push(CSV_COLUMNS.map(([, value]) => csvCell(value(row))).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** A timestamped, filesystem-safe .csv name. */
export function loginHistoryCsvFilename(now = new Date()) {
  const stamp = now.toISOString().slice(0, 16).replace(/[:T]/g, '-');
  return `login-history-${stamp}.csv`;
}

/** Prunes rows older than the fixed 30-day window; the RPC re-checks the admin claim. */
export async function pruneLoginHistory({ signal } = {}) {
  let query = supabase.rpc('admin_prune_login_history');
  if (signal) query = query.abortSignal(signal);
  const { data, error } = await query;
  if (error) {
    throw new LoginHistoryError(
      error.code === '42501' ? 'forbidden' : 'db', error.message,
    );
  }
  return Number(data ?? 0);
}
