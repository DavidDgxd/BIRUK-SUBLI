import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock('./supabase.js', () => ({ supabase: { rpc } }));

import {
  buildLoginHistoryCsv,
  clampLoginHistoryPage,
  coarseFailureReason,
  describeDevice,
  fetchLoginHistory,
  LoginHistoryError,
  loginHistoryCsvFilename,
  loginHistoryOffset,
  LOGIN_HISTORY_PAGE_SIZE,
  LOGIN_HISTORY_RETENTION_DAYS,
  formatManilaTime,
  manilaCalendarDay,
  manilaDateBoundary,
  mapLoginHistoryRow,
  pruneLoginHistory,
  recordLoginAttempt,
} from './loginHistory.js';

/**
 * A PostgREST builder stand-in: awaitable on its own, and also awaitable after
 * `.abortSignal(signal)`, the way supabase-js chains the two.
 */
function resolved({ data = null, error = null } = {}) {
  const payload = { data, error };
  return {
    abortSignal: vi.fn().mockResolvedValue(payload),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(payload).then(onFulfilled, onRejected),
  };
}

const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const SAFARI_IOS =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) ' +
  'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 ' +
  'Mobile/15E148 Safari/604.1';
const CHROME_ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const CHROME_MACOS =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

describe('describeDevice', () => {
  it('names the browser and the system', () => {
    expect(describeDevice(CHROME_WINDOWS)).toBe('Chrome on Windows');
    expect(describeDevice(SAFARI_IOS)).toBe('Safari on iOS');
    expect(describeDevice(CHROME_ANDROID)).toBe('Chrome on Android');
    expect(describeDevice(CHROME_MACOS)).toBe('Chrome on macOS');
  });

  it('recognises Edge before the Chrome token it carries', () => {
    const userAgent =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
      '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0';
    expect(describeDevice(userAgent)).toBe('Edge on Windows');
  });

  it('does not mistake an iPhone for a desktop Mac', () => {
    expect(describeDevice(SAFARI_IOS)).not.toContain('macOS');
  });

  it('returns an empty label for an empty user agent', () => {
    expect(describeDevice('')).toBe('');
    expect(describeDevice(null)).not.toBeUndefined();
  });

  it('falls back to a bounded slice of an unrecognised user agent', () => {
    expect(describeDevice('HeadlessBot/1.0 (custom)')).toBe(
      'HeadlessBot/1.0 (custom)',
    );

    const long = 'X'.repeat(400);
    expect(describeDevice(long)).toHaveLength(120);
  });
});

describe('coarseFailureReason', () => {
  it('maps a credential mismatch', () => {
    expect(coarseFailureReason({ code: 'credentials' })).toBe(
      'invalid_credentials',
    );
  });

  it('maps an authenticated but unusable office account', () => {
    expect(coarseFailureReason({ code: 'suspended' })).toBe('inactive_office');
    expect(coarseFailureReason({ code: 'unlinked' })).toBe('inactive_office');
  });

  it('maps everything else to the generic bucket', () => {
    expect(coarseFailureReason({ code: 'db' })).toBe('auth_error');
    expect(coarseFailureReason(undefined)).toBe('auth_error');
    expect(coarseFailureReason(new Error('socket hang up'))).toBe('auth_error');
  });

  it('recognises the GoTrue message when no code is attached', () => {
    expect(
      coarseFailureReason(new Error('Invalid login credentials')),
    ).toBe('invalid_credentials');
  });
});

describe('Asia/Manila date bounds', () => {
  it('builds and normalises day bounds on the campus calendar', () => {
    expect(manilaDateBoundary('2026-11-01', false)).toBe(
      '2026-10-31T16:00:00.000Z',
    );
    expect(manilaDateBoundary('2026-11-01', true)).toBe(
      '2026-11-01T15:59:59.999Z',
    );
    expect(manilaCalendarDay('2026-11-20T16:30:00Z')).toBe('2026-11-21');
    expect(manilaCalendarDay('2026-11-21T15:30:00Z')).toBe('2026-11-21');
    expect(manilaDateBoundary('', false)).toBeNull();
  });

  it('shows times on the Manila clock, matching the day filters', () => {
    // 16:30 UTC on Nov 20 is already 00:30 on Nov 21 in Manila, the same day
    // manilaCalendarDay and the To/From filters put it on.
    const shown = formatManilaTime('2026-11-20T16:30:00Z');
    expect(shown).toContain('Nov 21, 2026');
    expect(shown).toMatch(/12:30\sAM/);
    expect(formatManilaTime('not a date')).toBe('—');
  });
});

describe('recordLoginAttempt', () => {
  beforeEach(() => {
    rpc.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('sends a successful attempt with the device summary', async () => {
    rpc.mockReturnValue(resolved());

    await expect(
      recordLoginAttempt({
        account: '  security@ubaguio.edu.ph ',
        status: 'success',
        deviceInfo: 'Chrome on Windows',
      }),
    ).resolves.toBe(true);

    expect(rpc).toHaveBeenCalledWith('record_login_attempt', {
      p_account: 'security@ubaguio.edu.ph',
      p_status: 'success',
      p_failure_reason: null,
      p_device_info: 'Chrome on Windows',
    });
  });

  it('sends a failed attempt with the coarse reason', async () => {
    rpc.mockReturnValue(resolved());

    await recordLoginAttempt({
      account: 'someone@example.test',
      status: 'failed',
      failureReason: 'invalid_credentials',
      deviceInfo: 'Safari on iOS',
    });

    expect(rpc).toHaveBeenCalledWith('record_login_attempt', {
      p_account: 'someone@example.test',
      p_status: 'failed',
      p_failure_reason: 'invalid_credentials',
      p_device_info: 'Safari on iOS',
    });
  });

  it('defaults a failure with no reason to auth_error', async () => {
    rpc.mockReturnValue(resolved());

    await recordLoginAttempt({ account: 'someone@example.test', status: 'failed' });

    expect(rpc).toHaveBeenCalledWith(
      'record_login_attempt',
      expect.objectContaining({
        p_status: 'failed',
        p_failure_reason: 'auth_error',
      }),
    );
  });

  it('bounds the account and device fields before sending', async () => {
    rpc.mockReturnValue(resolved());

    await recordLoginAttempt({
      account: 'a'.repeat(300),
      deviceInfo: 'd'.repeat(300),
    });

    const [, payload] = rpc.mock.calls[0];
    expect(payload.p_account).toHaveLength(200);
    expect(payload.p_device_info).toHaveLength(200);
  });

  it('swallows an RPC error so sign-in never depends on the audit write', async () => {
    rpc.mockReturnValue(resolved({ error: { message: 'database unavailable' } }));

    await expect(
      recordLoginAttempt({ account: 'security@ubaguio.edu.ph' }),
    ).resolves.toBe(false);
  });

  it('swallows a transport failure', async () => {
    rpc.mockImplementation(() => {
      throw new Error('offline');
    });

    await expect(
      recordLoginAttempt({ account: 'security@ubaguio.edu.ph' }),
    ).resolves.toBe(false);
  });
});

describe('login history paging', () => {
  it('keeps one page at ten rows and a fixed 30-day window', () => {
    expect(LOGIN_HISTORY_PAGE_SIZE).toBe(10);
    expect(LOGIN_HISTORY_RETENTION_DAYS).toBe(30);
  });

  it('turns a one-based page into a zero-based offset', () => {
    expect(loginHistoryOffset(1)).toBe(0);
    expect(loginHistoryOffset(2)).toBe(10);
    expect(loginHistoryOffset(3)).toBe(20);
    expect(loginHistoryOffset(0)).toBe(0);
    expect(loginHistoryOffset(-4)).toBe(0);
    expect(loginHistoryOffset(2, 25)).toBe(25);
  });

  it('clamps to the last page that still has rows', () => {
    expect(clampLoginHistoryPage(1, 24)).toBe(1);
    expect(clampLoginHistoryPage(2, 24)).toBe(2);
    expect(clampLoginHistoryPage(9, 24)).toBe(3);
    expect(clampLoginHistoryPage(3, 20)).toBe(2);
  });

  it('handles zero rows and bad input without NaN or division by zero', () => {
    expect(clampLoginHistoryPage(1, 0)).toBe(1);
    expect(clampLoginHistoryPage(4, 0)).toBe(1);
    expect(clampLoginHistoryPage(1, undefined)).toBe(1);
    expect(clampLoginHistoryPage(1, 'not a number')).toBe(1);
    expect(loginHistoryOffset(1, 0)).toBe(0);
  });
});

describe('fetchLoginHistory', () => {
  const row = {
    id: '11111111-1111-1111-1111-111111111111',
    occurred_at: '2026-11-20T08:15:00Z',
    account_label: 'University of Baguio Security Office',
    office_id: 'UB_SECURITY',
    role: 'office_staff',
    status: 'success',
    failure_reason: null,
    device_info: 'Chrome on Windows',
    total_count: 24,
  };

  beforeEach(() => {
    rpc.mockReset();
  });

  it('sends every filter and the first page to the admin RPC', async () => {
    rpc.mockReturnValue(resolved({ data: [row] }));

    await fetchLoginHistory({
      officeId: 'UB_SECURITY',
      search: '  security  ',
      status: 'failed',
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
      page: 1,
    });

    expect(rpc).toHaveBeenCalledWith('admin_list_login_history', {
      p_office_id: 'UB_SECURITY',
      p_search: 'security',
      p_status: 'failed',
      p_date_from: '2026-10-31T16:00:00.000Z',
      p_date_to: '2026-11-30T15:59:59.999Z',
      p_limit: 10,
      p_offset: 0,
      p_role: null,
    });
  });

  it('returns the rows and the total carried by the window count', async () => {
    rpc.mockReturnValue(resolved({ data: [row] }));

    const result = await fetchLoginHistory();

    expect(result.rows).toHaveLength(1);
    expect(result.totalCount).toBe(24);
  });

  it('returns an empty page with a zero total instead of NaN', async () => {
    rpc.mockReturnValue(resolved({ data: [] }));

    await expect(fetchLoginHistory()).resolves.toEqual({
      rows: [],
      totalCount: 0,
    });
  });

  it('passes a valid role filter and drops an unknown one', async () => {
    rpc.mockReturnValue(resolved({ data: [] }));

    await fetchLoginHistory({ role: 'central_admin' });
    expect(rpc.mock.calls[0][1].p_role).toBe('central_admin');

    await fetchLoginHistory({ role: 'superuser' });
    expect(rpc.mock.calls[1][1].p_role).toBeNull();
  });

  it('treats an empty office, search and status as unfiltered', async () => {
    rpc.mockReturnValue(resolved({ data: [] }));

    await fetchLoginHistory({ officeId: '', search: '   ', status: 'all' });

    expect(rpc).toHaveBeenCalledWith('admin_list_login_history', {
      p_office_id: null,
      p_search: null,
      p_status: null,
      p_date_from: null,
      p_date_to: null,
      p_limit: 10,
      p_offset: 0,
      p_role: null,
    });
  });

  it('computes the offset from the page and clamps the page size', async () => {
    rpc.mockReturnValue(resolved({ data: [] }));

    await fetchLoginHistory({ page: 2 });
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_limit: 10, p_offset: 10 });

    await fetchLoginHistory({ page: 3, pageSize: 25 });
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_limit: 25, p_offset: 50 });

    await fetchLoginHistory({ page: 0 });
    expect(rpc.mock.calls[2][1]).toMatchObject({ p_limit: 10, p_offset: 0 });
  });

  it('maps a row onto display labels', async () => {
    rpc.mockReturnValue(resolved({ data: [row] }));

    const { rows: [mapped] } = await fetchLoginHistory();

    expect(mapped).toMatchObject({
      id: row.id,
      occurredAt: row.occurred_at,
      accountLabel: row.account_label,
      officeId: 'UB_SECURITY',
      roleLabel: 'Office staff',
      statusLabel: 'Success',
      failureLabel: null,
      deviceLabel: 'Chrome on Windows',
    });
  });

  it('labels a coarse failure reason and a missing device', async () => {
    rpc.mockReturnValue(
      resolved({
        data: [
          {
            ...row,
            role: 'unknown',
            status: 'failed',
            failure_reason: 'invalid_credentials',
            device_info: '',
          },
        ],
      }),
    );

    const { rows: [mapped] } = await fetchLoginHistory();

    expect(mapped.roleLabel).toBe('Unknown');
    expect(mapped.statusLabel).toBe('Failed');
    expect(mapped.failureLabel).toBe('Invalid credentials');
    expect(mapped.deviceLabel).toBe('Unknown device');
  });

  it('passes an abort signal through when one is given', async () => {
    const pending = resolved({ data: [] });
    rpc.mockReturnValue(pending);
    const controller = new AbortController();

    await fetchLoginHistory({}, { signal: controller.signal });

    expect(pending.abortSignal).toHaveBeenCalledWith(controller.signal);
  });

  it('reports a 42501 as a forbidden error and anything else as db', async () => {
    rpc.mockReturnValue(
      resolved({ error: { code: '42501', message: 'admin only' } }),
    );
    await expect(fetchLoginHistory()).rejects.toMatchObject({
      name: 'LoginHistoryError',
      code: 'forbidden',
    });

    rpc.mockReturnValue(
      resolved({ error: { code: 'XX000', message: 'boom' } }),
    );
    await expect(fetchLoginHistory()).rejects.toBeInstanceOf(
      LoginHistoryError,
    );
  });

  it('falls back to unknown for a reason the UI does not know', () => {
    const mapped = mapLoginHistoryRow({
      ...row,
      role: 'central_admin',
      status: 'failed',
      failure_reason: 'something_new',
    });

    expect(mapped.roleLabel).toBe('Central admin');
    expect(mapped.failureLabel).toBe('Sign-in error');
  });
});

describe('CSV export', () => {
  const mapped = {
    occurredAt: '2026-11-20T09:30:00Z',
    accountLabel: 'University of Baguio Security Office',
    roleLabel: 'Office staff',
    statusLabel: 'Success',
    failureLabel: null,
    deviceLabel: 'Chrome on Windows',
    user_id: 'secret-user-id',
  };

  it('exports only the visible table columns', () => {
    const csv = buildLoginHistoryCsv([mapped]);
    expect(csv.split('\r\n')[0]).toBe(
      'When (UTC),Office or account,Role,Status,Failure reason,Device',
    );
    expect(csv).toContain('University of Baguio Security Office');
    expect(csv).toContain('Office staff');
    expect(csv).not.toContain('secret-user-id');
    expect(csv).not.toContain('user_id');
  });

  it('escapes commas, quotes, newlines and formula prefixes', () => {
    const csv = buildLoginHistoryCsv([{
      ...mapped,
      accountLabel: '=SUM(1,2)',
      deviceLabel: 'Line\nTwo',
      failureLabel: 'say "hi"',
    }]);
    expect(csv).toContain('"\'=SUM(1,2)"');
    expect(csv).toContain('"Line\nTwo"');
    expect(csv).toContain('"say ""hi"""');
  });

  it('builds a timestamped filename', () => {
    expect(loginHistoryCsvFilename(new Date('2026-11-27T03:04:05Z'))).toBe(
      'login-history-2026-11-27-03-04.csv',
    );
  });
});

describe('pruneLoginHistory', () => {
  beforeEach(() => rpc.mockReset());

  it('prunes the fixed window and returns the deleted count', async () => {
    rpc.mockReturnValue(resolved({ data: 12 }));
    await expect(pruneLoginHistory()).resolves.toBe(12);
    expect(rpc).toHaveBeenCalledWith('admin_prune_login_history');
  });

  it('sends no retention window, so 90 days cannot be requested again', async () => {
    rpc.mockReturnValue(resolved({ data: 0 }));
    await pruneLoginHistory();

    // One argument: the RPC name. There is no p_retain_days to configure.
    expect(rpc.mock.calls[0]).toHaveLength(1);
    expect(rpc.mock.calls[0][0]).toBe('admin_prune_login_history');
  });

  it('reports a 42501 as forbidden and other failures as db', async () => {
    rpc.mockReturnValue(
      resolved({ error: { code: '42501', message: 'admin only' } }),
    );
    await expect(pruneLoginHistory()).rejects.toMatchObject({ code: 'forbidden' });
    rpc.mockReturnValue(resolved({ error: { code: 'XX000', message: 'boom' } }));
    await expect(pruneLoginHistory()).rejects.toMatchObject({ code: 'db' });
  });
});
