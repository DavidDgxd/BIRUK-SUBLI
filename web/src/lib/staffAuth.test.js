import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * The inactive-office audit row is written while the session still exists,
 * so record_login_attempt can trust auth.uid() and keep the inactive_office
 * reason. Signing out first would leave an anonymous caller, and the server
 * would downgrade the row to auth_error. These tests pin that order.
 */

const { calls, auth, office } = vi.hoisted(() => ({
  calls: [],
  auth: { signInWithPassword: null, signOut: null },
  office: { row: null },
}));

vi.mock('./supabase.js', () => ({
  supabase: {
    auth,
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            calls.push('resolveOffice');
            return { data: office.row, error: null };
          },
        }),
      }),
    }),
  },
}));

vi.mock('./loginHistory.js', () => ({
  recordLoginAttempt: vi.fn(async (attempt) => {
    calls.push(['record', attempt]);
    return true;
  }),
}));

import { recordLoginAttempt } from './loginHistory.js';
import { signInWithSiteCredentials } from './staffAuth.js';

const USER = { id: 'user-office', email: 'library@ubaguio.edu.ph', app_metadata: {} };

describe('signInWithSiteCredentials for an inactive office', () => {
  beforeEach(() => {
    calls.length = 0;
    recordLoginAttempt.mockClear();
    auth.signInWithPassword = vi.fn(async () => {
      calls.push('signIn');
      return { data: { user: USER }, error: null };
    });
    auth.signOut = vi.fn(async () => {
      calls.push('signOut');
      return { error: null };
    });
  });

  it('records an unlinked login before signing it out', async () => {
    office.row = null;

    await expect(
      signInWithSiteCredentials(USER.email, 'secret'),
    ).rejects.toMatchObject({ code: 'unlinked', auditRecorded: true });

    expect(calls).toEqual([
      'signIn',
      'resolveOffice',
      [
        'record',
        { account: USER.email, status: 'failed', failureReason: 'inactive_office' },
      ],
      'signOut',
    ]);
  });

  it('records a suspended office before signing it out', async () => {
    office.row = {
      id: 'UB_LIBRARY',
      name: 'University of Baguio Library',
      counter_hours: 'Mon-Fri',
      status: 'suspended',
      auth_user_id: USER.id,
    };

    await expect(
      signInWithSiteCredentials(USER.email, 'secret'),
    ).rejects.toMatchObject({ code: 'suspended', auditRecorded: true });

    expect(calls).toEqual([
      'signIn',
      'resolveOffice',
      [
        'record',
        {
          account: 'University of Baguio Library',
          status: 'failed',
          failureReason: 'inactive_office',
        },
      ],
      'signOut',
    ]);
  });

  it('records nothing and keeps the session for an active office', async () => {
    office.row = {
      id: 'UB_LIBRARY',
      name: 'University of Baguio Library',
      counter_hours: 'Mon-Fri',
      status: 'active',
      auth_user_id: USER.id,
    };

    await expect(
      signInWithSiteCredentials(USER.email, 'secret'),
    ).resolves.toMatchObject({ officeId: 'UB_LIBRARY' });

    expect(recordLoginAttempt).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });
});
