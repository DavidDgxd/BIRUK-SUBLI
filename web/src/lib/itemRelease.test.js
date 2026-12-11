import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock('./supabase.js', () => ({ supabase: { rpc } }));

import { releaseItemAtCounter } from './itemRelease.js';

function resolvedRpc(error = null) {
  return { abortSignal: vi.fn().mockResolvedValue({ error }) };
}

const baseRelease = {
  itemId: ' 11111111-1111-1111-1111-111111111111 ',
  officeId: ' UB_SECURITY ',
  claimantName: '  Maria Santos  ',
  claimantIdRef: ' UMID-4921 ',
  releasedByName: '  Juan Dela Cruz  ',
  releaseNotes: '  Authorization letter on file.  ',
  signal: new AbortController().signal,
};

describe('releaseItemAtCounter', () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it('sends trimmed claimant details to the release RPC', async () => {
    rpc.mockReturnValue(resolvedRpc());

    await expect(releaseItemAtCounter(baseRelease)).resolves.toEqual({
      claimantName: 'Maria Santos',
      claimantIdRef: 'UMID-4921',
    });

    expect(rpc).toHaveBeenCalledWith('release_item_at_counter', {
      p_item_id: '11111111-1111-1111-1111-111111111111',
      p_releasing_office_id: 'UB_SECURITY',
      p_claimant_name: 'Maria Santos',
      p_claimant_id_ref: 'UMID-4921',
      p_released_by_name: 'Juan Dela Cruz',
      p_release_notes: 'Authorization letter on file.',
      p_cancel_reason: null,
      p_one_tenth_reward_receipt_no: null,
      p_high_value_acknowledged: false,
    });
  });

  it('requires the acknowledgment before releasing high-value cash', async () => {
    await expect(
      releaseItemAtCounter({
        ...baseRelease,
        highValueCash: true,
        highValueAcknowledged: false,
      }),
    ).rejects.toMatchObject({
      name: 'ItemReleaseError',
      code: 'validation',
      message:
        'Confirm the claimant correctly stated the amount and the bills or coins.',
    });

    expect(rpc).not.toHaveBeenCalled();
  });

  it('sends the acknowledgment once the high-value box is ticked', async () => {
    rpc.mockReturnValue(resolvedRpc());

    await releaseItemAtCounter({
      ...baseRelease,
      highValueCash: true,
      highValueAcknowledged: true,
    });

    expect(rpc).toHaveBeenCalledWith(
      'release_item_at_counter',
      expect.objectContaining({ p_high_value_acknowledged: true }),
    );
  });

  it.each([
    ['item id', { itemId: '   ' }],
    ['releasing office', { officeId: '' }],
    ['claimant name', { claimantName: '   ' }],
    ['ID reference', { claimantIdRef: '' }],
    ['released-by name', { releasedByName: '   ' }],
  ])('rejects a blank %s before calling the RPC', async (_label, change) => {
    await expect(
      releaseItemAtCounter({ ...baseRelease, ...change }),
    ).rejects.toMatchObject({ name: 'ItemReleaseError', code: 'validation' });

    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejects a released-by name over 80 characters before the RPC', async () => {
    await expect(
      releaseItemAtCounter({ ...baseRelease, releasedByName: 'x'.repeat(81) }),
    ).rejects.toMatchObject({
      name: 'ItemReleaseError',
      code: 'validation',
      message: 'Your name must be 80 characters or fewer.',
    });

    expect(rpc).not.toHaveBeenCalled();
  });

  it('keeps optional release notes null when left blank', async () => {
    rpc.mockReturnValue(resolvedRpc());

    await releaseItemAtCounter({ ...baseRelease, releaseNotes: '   ' });

    expect(rpc).toHaveBeenCalledWith(
      'release_item_at_counter',
      expect.objectContaining({ p_release_notes: null }),
    );
  });

  it.each([
    ['42501', 'forbidden'],
    ['55000', 'duplicate'],
    ['22023', 'validation'],
    ['XX000', 'db'],
  ])('maps SQLSTATE %s to %s', async (code, expected) => {
    rpc.mockReturnValue(resolvedRpc({ code, message: 'release failed' }));

    await expect(releaseItemAtCounter(baseRelease)).rejects.toMatchObject({
      name: 'ItemReleaseError',
      code: expected,
    });
  });

  it('recognises a duplicate message when the driver omits SQLSTATE', async () => {
    rpc.mockReturnValue(
      resolvedRpc({
        message:
          'Item 11111111-1111-1111-1111-111111111111 has already been released or is no longer held.',
      }),
    );

    await expect(releaseItemAtCounter(baseRelease)).rejects.toMatchObject({
      code: 'duplicate',
    });
  });

  it('sends the Art. 720 cancellation and reward receipt for a past-due cash claim', async () => {
    rpc.mockReturnValue(resolvedRpc());

    await releaseItemAtCounter({
      ...baseRelease,
      cancelReason: '  Owner claimed within the claim window.  ',
      oneTenthRewardReceiptNumber: ' OR-720-0042 ',
      cashRewardDue: true,
    });

    expect(rpc).toHaveBeenCalledWith(
      'release_item_at_counter',
      expect.objectContaining({
        p_cancel_reason: 'Owner claimed within the claim window.',
        p_one_tenth_reward_receipt_no: 'OR-720-0042',
      }),
    );
  });

  it.each([
    ['cancellation reason', { cancelReason: '   ' }],
    ['1/10th reward receipt', { oneTenthRewardReceiptNumber: '' }],
  ])(
    'rejects a missing Art. 720 %s before the RPC',
    async (_label, change) => {
      await expect(
        releaseItemAtCounter({
          ...baseRelease,
          cancelReason: 'Owner claimed.',
          oneTenthRewardReceiptNumber: 'OR-720-0042',
          cashRewardDue: true,
          ...change,
        }),
      ).rejects.toMatchObject({ name: 'ItemReleaseError', code: 'validation' });

      expect(rpc).not.toHaveBeenCalled();
    },
  );
});
