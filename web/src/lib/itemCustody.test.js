import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock('./supabase.js', () => ({ supabase: { rpc } }));

import { fetchCustodyRecord, mapCustodyRecord } from './itemCustody.js';

const PAID_OUT = {
  id: 'item-1',
  ref_code: 'BS-0101',
  title: 'Brown envelope',
  category: 'Cash',
  status: 'paid_to_finder',
  is_high_value_cash: false,
  holding_office_name: 'University of Baguio Security Office',
  received_by_name: 'Rosa Reyes',
  finder_payout_name: 'Ana Reyes',
  finder_payout_id_type: 'UMID',
  finder_payout_id_last4: '4921',
  finder_payout_receipt_no: 'OR-7781',
  finder_payout_amount: '5000.00',
  finder_payout_office_name: 'University of Baguio Security Office',
  finder_payout_by_name: 'Juan Dela Cruz',
  finder_payout_at: '2026-11-29T06:05:00Z',
  claimant_name: null,
  claimant_id_last4: null,
  releasing_office_name: null,
  released_at: null,
  pending_payout_cancelled_at: null,
  pending_payout_cancelled_office_name: null,
  pending_payout_cancel_reason: null,
  one_tenth_reward_amount: null,
  one_tenth_reward_receipt_no: null,
};

const OWNER_CLAIM = {
  ...PAID_OUT,
  status: 'released',
  finder_payout_name: null,
  finder_payout_id_type: null,
  finder_payout_id_last4: null,
  finder_payout_receipt_no: null,
  finder_payout_amount: null,
  finder_payout_office_name: null,
  finder_payout_at: null,
  claimant_name: 'Jose Santos',
  claimant_id_last4: '6789',
  releasing_office_name: 'University of Baguio Security Office',
  released_at: '2026-11-28T02:00:00Z',
  released_by_name: 'Juan Dela Cruz',
  pending_payout_cancelled_at: '2026-11-28T02:00:00Z',
  pending_payout_cancelled_office_name: 'University of Baguio Security Office',
  pending_payout_cancel_reason: 'Owner claimed after the reward date',
  one_tenth_reward_amount: '300.00',
  one_tenth_reward_receipt_no: 'OR-7790',
};

function resolvedRpc({ data = [], error = null } = {}) {
  return { abortSignal: vi.fn().mockResolvedValue({ data, error }) };
}

describe('mapCustodyRecord', () => {
  it('maps a finder payout onto the receipt shape', () => {
    expect(mapCustodyRecord(PAID_OUT)).toEqual({
      id: 'item-1',
      refCode: 'BS-0101',
      title: 'Brown envelope',
      category: 'Cash',
      status: 'paid_to_finder',
      isHighValueCash: false,
      holdingOfficeName: 'University of Baguio Security Office',
      receivedByName: 'Rosa Reyes',
      payout: {
        finderName: 'Ana Reyes',
        idType: 'UMID',
        idLast4: '4921',
        receiptNumber: 'OR-7781',
        amount: 5000,
        staff: 'University of Baguio Security Office',
        paidOutByName: 'Juan Dela Cruz',
        at: '2026-11-29T06:05:00Z',
      },
      release: null,
      ownerClaim: null,
    });
  });

  it('maps a released owner claim with its Art. 720 record', () => {
    const record = mapCustodyRecord(OWNER_CLAIM);
    expect(record.payout).toBeNull();
    expect(record.release).toEqual({
      claimantName: 'Jose Santos',
      idLast4: '6789',
      staff: 'University of Baguio Security Office',
      handlerName: 'Juan Dela Cruz',
      at: '2026-11-28T02:00:00Z',
    });
    expect(record.receivedByName).toBe('Rosa Reyes');
    expect(record.ownerClaim).toEqual({
      reason: 'Owner claimed after the reward date',
      rewardAmount: 300,
      receiptNumber: 'OR-7790',
      staff: 'University of Baguio Security Office',
      at: '2026-11-28T02:00:00Z',
    });
  });

  it('carries the US-46 high-value flag onto the record', () => {
    expect(
      mapCustodyRecord({ ...PAID_OUT, is_high_value_cash: true })
        .isHighValueCash,
    ).toBe(true);
  });

  it('leaves out the Art. 720 record for an ordinary release', () => {
    const record = mapCustodyRecord({
      ...OWNER_CLAIM,
      pending_payout_cancelled_at: null,
    });
    expect(record.release).not.toBeNull();
    expect(record.ownerClaim).toBeNull();
  });
});

describe('fetchCustodyRecord', () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it('asks for one item and returns its record', async () => {
    rpc.mockReturnValue(resolvedRpc({ data: [PAID_OUT] }));
    const record = await fetchCustodyRecord(
      'item-1',
      new AbortController().signal,
    );
    expect(rpc).toHaveBeenCalledWith('get_item_custody_record', {
      p_item_id: 'item-1',
    });
    expect(record.payout.receiptNumber).toBe('OR-7781');
  });

  it('returns null when the item has no closed record', async () => {
    rpc.mockReturnValue(resolvedRpc({ data: [] }));
    await expect(
      fetchCustodyRecord('item-1', new AbortController().signal),
    ).resolves.toBeNull();
  });

  it('marks a refusal as forbidden and anything else as db', async () => {
    for (const [code, expected] of [
      ['42501', 'forbidden'],
      ['XX000', 'db'],
    ]) {
      rpc.mockReturnValue(resolvedRpc({ error: { code, message: 'no' } }));
      await expect(
        fetchCustodyRecord('item-1', new AbortController().signal),
      ).rejects.toMatchObject({ name: 'ItemCustodyError', code: expected });
    }
  });
});
