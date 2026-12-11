import { supabase } from './supabase.js';

/** code: 'validation' | 'forbidden' | 'state' | 'db' */
export class ItemCashAmountError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ItemCashAmountError';
    this.code = code;
  }
}

const ERROR_CODES = {
  '22023': 'validation',
  '42501': 'forbidden',
  '55000': 'state',
};

function cashAmountError(error) {
  const known = ERROR_CODES[error?.code];
  if (known) return new ItemCashAmountError(known, error.message);

  const message = String(error?.message ?? '');
  if (/greater than zero/i.test(message)) {
    return new ItemCashAmountError('validation', message);
  }
  if (/only the office holding|active office/i.test(message)) {
    return new ItemCashAmountError('forbidden', message);
  }
  if (/no longer held|not a cash item|could not be updated/i.test(message)) {
    return new ItemCashAmountError('state', message);
  }
  return new ItemCashAmountError(
    'db',
    message || 'We could not save the cash amount. Please try again.',
  );
}

/**
 * Records or corrects the counted amount on a cash row (US-46). Legacy cash
 * may have a null amount; the holding office fills it in from the item page.
 * The generated high-value flag is recomputed by the database.
 *
 * Resolves to { cashAmount, isHighValueCash }. Throws ItemCashAmountError with
 * code 'validation' (empty, zero or negative amount), 'forbidden' (not the
 * holding office), 'state' (no longer held or not cash), or 'db'. An abort
 * propagates as-is.
 */
export async function setItemCashAmount({ itemId, cashAmount, signal } = {}) {
  const cleanItemId = (itemId ?? '').trim();
  const text = String(cashAmount ?? '').trim();
  const value = Number(text);

  if (!cleanItemId) {
    throw new ItemCashAmountError('validation', 'An item is required.');
  }
  if (!text || !Number.isFinite(value) || value <= 0) {
    throw new ItemCashAmountError('validation', 'Enter the amount counted.');
  }

  let query = supabase.rpc('set_item_cash_amount', {
    p_item_id: cleanItemId,
    p_cash_amount: Math.round(value * 100) / 100,
  });
  if (signal) query = query.abortSignal(signal);

  const { data, error } = await query;
  if (error) throw cashAmountError(error);

  const row = Array.isArray(data) ? data[0] : data;
  return {
    cashAmount: row?.cash_amount == null ? null : Number(row.cash_amount),
    isHighValueCash: row?.is_high_value_cash === true,
  };
}
