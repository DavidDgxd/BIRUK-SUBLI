import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock('./supabase.js', () => ({ supabase: { rpc } }));

import {
  art720Reward,
  isRewardDateDue,
  itemStatusLabel,
  manilaToday,
  releaseCashRewardToFinder,
} from './cashReward.js';

function resolvedRpc(error = null) {
  return { abortSignal: vi.fn().mockResolvedValue({ error }) };
}

const basePayout = {
  itemId: ' 33333333-3333-3333-3333-333333333333 ',
  finderName: '  Ana Reyes  ',
  idType: ' National ID (PhilSys) ',
  idLast4: ' 4921 ',
  receiptNumber: ' OR-719-0010 ',
  paidOutByName: '  Juan Dela Cruz  ',
  signal: new AbortController().signal,
};

describe('releaseCashRewardToFinder', () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it('sends the trimmed receipt values to the payout RPC', async () => {
    rpc.mockReturnValue(resolvedRpc());

    await expect(releaseCashRewardToFinder(basePayout)).resolves.toEqual({
      finderName: 'Ana Reyes',
      idType: 'National ID (PhilSys)',
      idLast4: '4921',
      receiptNumber: 'OR-719-0010',
      paidOutByName: 'Juan Dela Cruz',
    });

    expect(rpc).toHaveBeenCalledWith('release_cash_reward_to_finder', {
      p_item_id: '33333333-3333-3333-3333-333333333333',
      p_finder_name: 'Ana Reyes',
      p_id_type: 'National ID (PhilSys)',
      p_id_last4: '4921',
      p_receipt_number: 'OR-719-0010',
      p_paid_out_by_name: 'Juan Dela Cruz',
    });
  });

  it.each([
    ['finder name', { finderName: '   ' }, /finder's name/i],
    ['ID type', { idType: '  ' }, /ID type/i],
    ['last 4 digits', { idLast4: '' }, /last 4 digits/i],
    ['receipt number', { receiptNumber: '  ' }, /receipt number/i],
    ['paid-out-by name', { paidOutByName: '   ' }, /your name/i],
  ])('names the missing %s', async (_label, change, expected) => {
    await expect(
      releaseCashRewardToFinder({ ...basePayout, ...change }),
    ).rejects.toMatchObject({
      name: 'CashRewardError',
      code: 'validation',
      message: expect.stringMatching(expected),
    });

    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejects a paid-out-by name over 80 characters', async () => {
    await expect(
      releaseCashRewardToFinder({ ...basePayout, paidOutByName: 'x'.repeat(81) }),
    ).rejects.toMatchObject({
      code: 'validation',
      message: 'Your name must be 80 characters or fewer.',
    });

    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['a full ID number', '123456789'],
    ['five digits', '12345'],
    ['three digits', '123'],
    ['letters', '12ab'],
    ['mixed ID text', 'UMID-4921'],
  ])('rejects %s with the privacy message', async (_label, idLast4) => {
    await expect(
      releaseCashRewardToFinder({ ...basePayout, idLast4 }),
    ).rejects.toMatchObject({
      code: 'validation',
      message: 'Enter only the last 4 digits of the ID number.',
    });

    expect(rpc).not.toHaveBeenCalled();
  });

  it('accepts exactly four digits', async () => {
    rpc.mockReturnValue(resolvedRpc());

    await expect(
      releaseCashRewardToFinder({ ...basePayout, idLast4: '0007' }),
    ).resolves.toMatchObject({ idLast4: '0007' });
  });

  it.each([
    ['22023', 'validation'],
    ['42501', 'forbidden'],
    ['55000', 'duplicate'],
    ['XX000', 'db'],
  ])('maps SQLSTATE %s to %s', async (code, expected) => {
    rpc.mockReturnValue(resolvedRpc({ code, message: 'payout failed' }));

    await expect(releaseCashRewardToFinder(basePayout)).rejects.toMatchObject({
      name: 'CashRewardError',
      code: expected,
    });
  });

  it('recognises an early payout when the driver omits SQLSTATE', async () => {
    rpc.mockReturnValue(
      resolvedRpc({
        message:
          'The six-month reward date for item 33333333-3333-3333-3333-333333333333 has not arrived yet.',
      }),
    );

    await expect(releaseCashRewardToFinder(basePayout)).rejects.toMatchObject({
      code: 'not-due',
    });
  });
});

describe('Art. 719 and Art. 720 amounts', () => {
  it('pays one-tenth of the amount to the owner claim, to the centavo', () => {
    expect(art720Reward(1500)).toBe(150);
    expect(art720Reward(1250.5)).toBe(125.05);
  });

  it('returns null when there is no amount to compute', () => {
    expect(art720Reward(0)).toBeNull();
    expect(art720Reward(null)).toBeNull();
  });
});

describe('isRewardDateDue', () => {
  const now = new Date('2026-11-29T04:00:00Z'); // 12:00 in Manila

  it('treats the reward date itself as due', () => {
    expect(isRewardDateDue('2026-11-29', now)).toBe(true);
    expect(isRewardDateDue('2026-11-29T00:00:00', now)).toBe(true);
  });

  it('rejects a future reward date and accepts a past one', () => {
    expect(isRewardDateDue('2026-11-30', now)).toBe(false);
    expect(isRewardDateDue('2026-05-20', now)).toBe(true);
  });

  it('uses the Manila date, not the browser date', () => {
    const lateUtc = new Date('2026-11-29T17:00:00Z'); // 30 Nov in Manila
    expect(manilaToday(lateUtc)).toBe('2026-11-30');
    expect(isRewardDateDue('2026-11-30', lateUtc)).toBe(true);
  });

  it('treats a missing or malformed date as not due', () => {
    expect(isRewardDateDue(null, now)).toBe(false);
    expect(isRewardDateDue('', now)).toBe(false);
    expect(isRewardDateDue('29 Nov 2026', now)).toBe(false);
  });
});

describe('itemStatusLabel', () => {
  it('distinguishes a finder payout from an owner release', () => {
    expect(itemStatusLabel('paid_to_finder')).toBe('Paid to finder');
    expect(itemStatusLabel('released')).toBe('Released to owner');
    expect(itemStatusLabel('paid_to_finder')).not.toBe(
      itemStatusLabel('released'),
    );
  });

  it('keeps the held and transfer labels', () => {
    expect(itemStatusLabel('held')).toBe('Held for collection');
    expect(itemStatusLabel('transferred')).toBe('Transferred');
  });
});
