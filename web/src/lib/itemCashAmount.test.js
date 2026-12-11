import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock('./supabase.js', () => ({ supabase: { rpc } }));

import {
  ItemCashAmountError,
  setItemCashAmount,
} from './itemCashAmount.js';

function resolvedRpc({ data = [], error = null } = {}) {
  return { abortSignal: vi.fn().mockResolvedValue({ data, error }) };
}

async function setAmount({ itemId = 'item-1', cashAmount = '1500' } = {}) {
  return setItemCashAmount({
    itemId,
    cashAmount,
    signal: new AbortController().signal,
  });
}

describe('setItemCashAmount', () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it('rounds the amount and returns the generated high-value flag', async () => {
    rpc.mockReturnValue(
      resolvedRpc({
        data: [{ cash_amount: '1500.00', is_high_value_cash: true }],
      }),
    );

    await expect(setAmount({ cashAmount: '1500.006' })).resolves.toEqual({
      cashAmount: 1500,
      isHighValueCash: true,
    });
    expect(rpc).toHaveBeenCalledWith('set_item_cash_amount', {
      p_item_id: 'item-1',
      p_cash_amount: 1500.01,
    });
  });

  it('returns null when the corrected amount is not reported', async () => {
    rpc.mockReturnValue(resolvedRpc({ data: [] }));

    await expect(setAmount()).resolves.toEqual({
      cashAmount: null,
      isHighValueCash: false,
    });
  });

  it('rejects a missing item, blank amount and non-positive amount', async () => {
    for (const input of [
      { itemId: '', cashAmount: '100' },
      { itemId: 'item-1', cashAmount: '   ' },
      { itemId: 'item-1', cashAmount: '0' },
      { itemId: 'item-1', cashAmount: '-1' },
      { itemId: 'item-1', cashAmount: 'abc' },
    ]) {
      await expect(
        setItemCashAmount({ ...input, signal: new AbortController().signal }),
      ).rejects.toMatchObject({ code: 'validation' });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it('maps database error codes to stable categories', async () => {
    for (const [code, expected] of [
      ['22023', 'validation'],
      ['42501', 'forbidden'],
      ['55000', 'state'],
      ['XX000', 'db'],
    ]) {
      rpc.mockReturnValue(
        resolvedRpc({ error: { code, message: 'database said no' } }),
      );
      await expect(setAmount()).rejects.toMatchObject({
        name: 'ItemCashAmountError',
        code: expected,
      });
    }
  });

  it('falls back to the message when the database has no error code', async () => {
    for (const [message, expected] of [
      ['A cash amount greater than zero is required.', 'validation'],
      ['Only the office holding the item can set the amount.', 'forbidden'],
      ['That item is no longer held.', 'state'],
    ]) {
      rpc.mockReturnValue(resolvedRpc({ error: { message } }));
      await expect(setAmount()).rejects.toMatchObject({ code: expected });
    }
  });

  it('uses a readable fallback for an unknown failure', async () => {
    rpc.mockReturnValue(resolvedRpc({ error: {} }));

    const error = await setAmount().catch((caught) => caught);
    expect(error).toBeInstanceOf(ItemCashAmountError);
    expect(error.code).toBe('db');
    expect(error.message).toBe(
      'We could not save the cash amount. Please try again.',
    );
  });
});
