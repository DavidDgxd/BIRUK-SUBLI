import { supabase } from './supabase.js';
import { finderRewardOnOwnerClaim } from './cashReminders.js';
import {
  HANDLER_NAME_MAX_LENGTH,
  handlerNameLength,
} from './handlerName.js';

/** code: 'validation' | 'forbidden' | 'duplicate' | 'not-due' | 'db' */
export class CashRewardError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CashRewardError';
    this.code = code;
  }
}

/** The only ID suffix the counter may store: exactly four digits. */
export const ID_LAST4_PATTERN = /^[0-9]{4}$/;

/*
 * ID types the desk accepts for the payout receipt. "Other government ID" is
 * the catch-all when a valid document is not listed; the officer types it into
 * the field, so no value is ever rejected for being off-list.
 */
export const FINDER_ID_TYPES = [
  'National ID (PhilSys)',
  'Student ID',
  "Driver's License",
  'UMID',
  'Passport',
  'Postal ID',
  'Other government ID',
];

const REWARD_ERROR_CODES = {
  '22023': 'validation',
  '42501': 'forbidden',
  '55000': 'duplicate',
};

function rewardError(error) {
  const message = String(error?.message ?? '');

  // 55000 covers both "already paid out" and "reward date not reached", so the
  // reason in the message decides before the SQLSTATE does.
  if (/already been paid out/i.test(message)) {
    return new CashRewardError('duplicate', message);
  }
  if (/has not arrived yet/i.test(message)) {
    return new CashRewardError('not-due', message);
  }

  const known = REWARD_ERROR_CODES[error?.code];
  if (known) return new CashRewardError(known, message);

  if (/not held by this office|signed-in office/i.test(message)) {
    return new CashRewardError('forbidden', message);
  }
  if (/required|last 4 digits/i.test(message)) {
    return new CashRewardError('validation', message);
  }

  return new CashRewardError(
    'db',
    message || 'We could not record the finder payout. Please try again.',
  );
}

/**
 * Records the payout of a held cash item to its finder (Civil Code Art. 719).
 *
 * The office pays the full amount held; there is no share or deduction. Only
 * the last four digits of the ID are sent, never the whole number.
 *
 * Resolves to the trimmed receipt values after the RPC commits. Throws
 * CashRewardError: 'validation' (a blank field or a bad ID suffix), 'forbidden'
 * (caller is not the holding office), 'duplicate' (already paid out),
 * 'not-due' (the six-month reward date has not arrived), or 'db'.
 */
export async function releaseCashRewardToFinder({
  itemId,
  finderName,
  idType,
  idLast4,
  receiptNumber,
  paidOutByName,
  signal,
} = {}) {
  const cleanItemId = (itemId ?? '').trim();
  const cleanName = (finderName ?? '').trim();
  const cleanIdType = (idType ?? '').trim();
  const cleanLast4 = (idLast4 ?? '').trim();
  const cleanReceipt = (receiptNumber ?? '').trim();
  const cleanPaidOutBy = (paidOutByName ?? '').trim();

  if (!cleanItemId) {
    throw new CashRewardError('validation', 'An item id is required.');
  }
  if (!cleanName) {
    throw new CashRewardError('validation', "Enter the finder's name.");
  }
  if (!cleanIdType) {
    throw new CashRewardError(
      'validation',
      'Enter the ID type the finder presented.',
    );
  }
  if (!cleanLast4) {
    throw new CashRewardError(
      'validation',
      "Enter the last 4 digits of the finder's ID number.",
    );
  }
  if (!ID_LAST4_PATTERN.test(cleanLast4)) {
    throw new CashRewardError(
      'validation',
      'Enter only the last 4 digits of the ID number.',
    );
  }
  if (!cleanReceipt) {
    throw new CashRewardError('validation', 'Enter the payout receipt number.');
  }
  if (!cleanPaidOutBy) {
    throw new CashRewardError(
      'validation',
      'Enter your name as the staff paying out this reward.',
    );
  }
  if (handlerNameLength(cleanPaidOutBy) > HANDLER_NAME_MAX_LENGTH) {
    throw new CashRewardError(
      'validation',
      `Your name must be ${HANDLER_NAME_MAX_LENGTH} characters or fewer.`,
    );
  }

  let query = supabase.rpc('release_cash_reward_to_finder', {
    p_item_id: cleanItemId,
    p_finder_name: cleanName,
    p_id_type: cleanIdType,
    p_id_last4: cleanLast4,
    p_receipt_number: cleanReceipt,
    p_paid_out_by_name: cleanPaidOutBy,
  });
  if (signal) query = query.abortSignal(signal);

  const { error } = await query;
  if (error) throw rewardError(error);

  return {
    finderName: cleanName,
    idType: cleanIdType,
    idLast4: cleanLast4,
    receiptNumber: cleanReceipt,
    paidOutByName: cleanPaidOutBy,
  };
}

/** Today's date in Asia/Manila as YYYY-MM-DD, the campus counter date. */
export function manilaToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * Whether the six-month reward date has arrived, judged by the campus date
 * rather than the browser's timezone. An item due today counts as due.
 */
export function isRewardDateDue(rewardDate, now = new Date()) {
  const value = (rewardDate ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return value <= manilaToday(now);
}

/** The owner's one-tenth finder reward on a past-due cash claim (Art. 720). */
export function art720Reward(amount) {
  return finderRewardOnOwnerClaim(amount);
}

const STATUS_LABELS = {
  held: 'Held for collection',
  released: 'Released to owner',
  paid_to_finder: 'Paid to finder',
  transferred: 'Transferred',
  disposed: 'Disposed',
};

/**
 * Staff-facing status label. 'Paid to finder' and 'Released to owner' are
 * different outcomes and must never read the same at the counter.
 */
export function itemStatusLabel(status) {
  return STATUS_LABELS[status] ?? status ?? '';
}
