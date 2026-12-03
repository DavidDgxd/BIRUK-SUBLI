import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc, embedText, embedItemText, embedImageOrNull } = vi.hoisted(() => ({
  rpc: vi.fn(),
  embedText: vi.fn(),
  embedItemText: vi.fn(),
  embedImageOrNull: vi.fn(),
}));

vi.mock('./supabase.js', () => ({ supabase: { rpc } }));

vi.mock('./aiService.js', () => ({
  MAX_EMBED_TEXT_LENGTH: 1000,
  embedText,
  embedItemText,
  embedImageOrNull,
  SearchError: class SearchError extends Error {
    constructor(code, message) {
      super(message);
      this.name = 'SearchError';
      this.code = code;
    }
  },
}));

import {
  LostReportError,
  staffCloseLostReport,
  staffLookupLostReport,
  submitLostReport,
} from './lostReport.js';

function unitVector(dim = 512) {
  return Array.from({ length: dim }, (_, index) => (index === 0 ? 1 : 0));
}

function rpcResult(data = null, error = null) {
  // Supabase's rpc() returns a thenable builder. Resolve it directly when no
  // signal is passed, and expose abortSignal for the paths that do pass one.
  const result = Promise.resolve({ data, error });
  result.abortSignal = vi.fn().mockResolvedValue({ data, error });
  return result;
}

/** A fetch-level failure: supabase-js rejects instead of returning { error }. */
function rpcRejection(thrown) {
  const result = Promise.reject(thrown);
  result.catch(() => {}); // keep the test runner quiet about the same promise
  result.abortSignal = vi.fn().mockRejectedValue(thrown);
  return result;
}

const baseReport = {
  description: 'Blue backpack with a white logo',
  areaRoute: 'Session Road',
  dateLost: '2026-11-10',
  contactInfo: ' 0917 000 0000 ',
  photo: null,
  signal: new AbortController().signal,
};

describe('submitLostReport', () => {
  beforeEach(() => {
    rpc.mockReset();
    embedText.mockReset();
    embedItemText.mockReset();
    embedImageOrNull.mockReset();
  });

  it('returns only the ref_code from the submission receipt', async () => {
    embedText.mockResolvedValue({ embedding: unitVector() });
    embedItemText.mockResolvedValue({ embedding: unitVector(384) });
    rpc.mockReturnValue(rpcResult([{ ref_code: 'LR-0100' }]));

    const receipt = await submitLostReport(baseReport);

    // Issue #193: no close key leaves the database, so nothing is exposed.
    expect(receipt).toEqual({ refCode: 'LR-0100', usedPhoto: false });
    expect(receipt).not.toHaveProperty('closeKey');

    expect(rpc).toHaveBeenCalledWith('submit_lost_report', {
      p_description: 'Blue backpack with a white logo',
      p_area_route: 'Session Road',
      p_date_lost: '2026-11-10',
      p_contact_info: '0917 000 0000',
      p_image_url: null,
      p_embedding: unitVector(),
      p_text_embedding: unitVector(384),
      p_image_embedding: null,
    });
  });

  it('omits p_time_lost when the optional time is blank', async () => {
    embedText.mockResolvedValue({ embedding: unitVector() });
    embedItemText.mockResolvedValue({ embedding: unitVector(384) });
    rpc.mockReturnValue(rpcResult([{ ref_code: 'LR-0100' }]));

    await submitLostReport(baseReport);

    const [, params] = rpc.mock.calls[0];
    expect(params).not.toHaveProperty('p_time_lost');
  });

  it('omits p_time_lost when the optional time is null or whitespace', async () => {
    embedText.mockResolvedValue({ embedding: unitVector() });
    embedItemText.mockResolvedValue({ embedding: unitVector(384) });
    rpc.mockReturnValue(rpcResult([{ ref_code: 'LR-0100' }]));

    await submitLostReport({ ...baseReport, timeLost: null });
    await submitLostReport({ ...baseReport, timeLost: '   ' });

    for (const [, params] of rpc.mock.calls) {
      expect(params).not.toHaveProperty('p_time_lost');
    }
  });

  it('sends the optional time when the citizen gives one', async () => {
    embedText.mockResolvedValue({ embedding: unitVector() });
    embedItemText.mockResolvedValue({ embedding: unitVector(384) });
    rpc.mockReturnValue(rpcResult([{ ref_code: 'LR-0102' }]));

    const receipt = await submitLostReport({ ...baseReport, timeLost: '14:30' });

    expect(receipt).toEqual({ refCode: 'LR-0102', usedPhoto: false });
    expect(rpc).toHaveBeenCalledWith(
      'submit_lost_report',
      expect.objectContaining({ p_time_lost: '14:30' }),
    );
  });

  it('still submits with a null text embedding when the BGE service fails', async () => {
    embedText.mockResolvedValue({ embedding: unitVector() });
    embedItemText.mockRejectedValue(new Error('BGE service unavailable'));
    rpc.mockReturnValue(rpcResult([{ ref_code: 'LR-0101' }]));

    await expect(submitLostReport(baseReport)).resolves.toEqual({
      refCode: 'LR-0101',
      usedPhoto: false,
    });

    expect(rpc).toHaveBeenCalledWith(
      'submit_lost_report',
      expect.objectContaining({
        p_embedding: unitVector(),
        p_text_embedding: null,
      }),
    );
  });

  it('rethrows an AbortError from the BGE tower without submitting', async () => {
    const aborted = Object.assign(new Error('Aborted'), {
      name: 'AbortError',
    });
    embedText.mockResolvedValue({ embedding: unitVector() });
    embedItemText.mockRejectedValue(aborted);

    await expect(submitLostReport(baseReport)).rejects.toBe(aborted);

    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejects an incomplete receipt instead of showing a blank code', async () => {
    embedText.mockResolvedValue({ embedding: unitVector() });
    embedItemText.mockResolvedValue({ embedding: unitVector(384) });
    rpc.mockReturnValue(rpcResult([{ ref_code: null }]));

    await expect(submitLostReport(baseReport)).rejects.toMatchObject({
      name: 'SearchError',
      code: 'db',
    });
  });
});

describe('staffLookupLostReport', () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it('maps only the counter summary and drops contact_info and created_at', async () => {
    rpc.mockReturnValue(
      rpcResult([
        {
          ref_code: 'LR-0100',
          description: 'Blue backpack',
          area_route: 'Session Road',
          date_lost: '2026-11-10',
          time_lost: '14:30:00',
          status: 'open',
          // Still present if an older database answers, so the mapping is what
          // keeps them out of the UI. close_key is retired (issue #193) but a
          // stale row must still never reach the counter.
          contact_info: '0917 000 0000',
          created_at: '2026-11-10T08:00:00Z',
          close_key: 'secret-close-key',
        },
      ]),
    );

    const summary = await staffLookupLostReport({ refCode: ' lr-0100 ' });

    expect(summary).toEqual({
      refCode: 'LR-0100',
      description: 'Blue backpack',
      areaRoute: 'Session Road',
      dateLost: '2026-11-10',
      timeLost: '14:30:00',
      status: 'open',
    });
    expect(summary).not.toHaveProperty('contactInfo');
    expect(summary).not.toHaveProperty('createdAt');
    expect(summary).not.toHaveProperty('closeKey');
    expect(rpc).toHaveBeenCalledWith('staff_lookup_lost_report', {
      p_ref_code: 'LR-0100',
    });
  });

  it('maps a missing time to null instead of crashing the counter', async () => {
    rpc.mockReturnValue(
      rpcResult([
        {
          ref_code: 'LR-0103',
          description: 'Grey umbrella',
          area_route: 'Main gate',
          date_lost: '2026-11-11',
          time_lost: null,
          status: 'open',
        },
      ]),
    );

    await expect(
      staffLookupLostReport({ refCode: 'LR-0103' }),
    ).resolves.toMatchObject({ refCode: 'LR-0103', timeLost: null });
  });

  it('resolves to null when no report carries that ref code', async () => {
    rpc.mockReturnValue(rpcResult([]));

    await expect(
      staffLookupLostReport({ refCode: 'LR-9999' }),
    ).resolves.toBeNull();
  });

  it('forwards the AbortSignal to the RPC builder', async () => {
    const probe = rpcResult([]);
    rpc.mockReturnValue(probe);
    const controller = new AbortController();

    await staffLookupLostReport({
      refCode: 'LR-0100',
      signal: controller.signal,
    });

    expect(probe.abortSignal).toHaveBeenCalledWith(controller.signal);
  });
});

describe('staffCloseLostReport', () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it('closes the report by ref code and returns the closed status', async () => {
    rpc.mockReturnValue(
      rpcResult([{ ref_code: 'LR-0100', status: 'closed', closed_at: 'now' }]),
    );

    await expect(
      staffCloseLostReport({ refCode: 'lr-0100' }),
    ).resolves.toEqual({
      refCode: 'LR-0100',
      status: 'closed',
      closedAt: 'now',
    });

    expect(rpc).toHaveBeenCalledWith('staff_close_lost_report', {
      p_ref_code: 'LR-0100',
    });
  });

  it('rejects a blank ref code before the RPC', async () => {
    await expect(
      staffCloseLostReport({ refCode: '   ' }),
    ).rejects.toMatchObject({
      name: 'LostReportError',
      code: 'validation',
    });

    expect(rpc).not.toHaveBeenCalled();
  });

  it('reports a missing report in counter language', async () => {
    rpc.mockReturnValue(
      rpcResult(null, {
        code: 'P0002',
        message: 'No lost report found for that reference code.',
      }),
    );

    await expect(
      staffCloseLostReport({ refCode: 'LR-9999' }),
    ).rejects.toMatchObject({
      name: 'LostReportError',
      code: 'not-found',
      message: 'No lost report found for that reference code.',
    });
  });

  it('shows the counter a generic failure when the RPC denies the session', async () => {
    rpc.mockReturnValue(
      rpcResult(null, {
        code: '42501',
        message: 'Only signed-in counter staff can close lost reports.',
      }),
    );

    await expect(
      staffCloseLostReport({ refCode: 'LR-0100' }),
    ).rejects.toMatchObject({
      name: 'LostReportError',
      code: 'db',
      message: 'We could not close that report right now.',
    });
  });

  it('does not surface a raw fetch error to the counter', async () => {
    rpc.mockReturnValue(rpcRejection(new TypeError('Failed to fetch')));

    const failure = await staffCloseLostReport({ refCode: 'LR-0100' }).catch(
      (error) => error,
    );

    expect(failure).toBeInstanceOf(LostReportError);
    expect(failure.code).toBe('db');
    expect(failure.message).not.toContain('fetch');
  });
});
