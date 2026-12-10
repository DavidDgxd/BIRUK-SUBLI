import { beforeEach, describe, expect, it, vi } from 'vitest';

const { from } = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock('./supabase.js', () => ({ supabase: { from } }));

import {
  StaffItemsError,
  fetchPrivateNotes,
  filterHeldItems,
  isLostReportCode,
  listHeldItems,
  receivedRangeError,
} from './staffItems.js';

/** A thenable chain mirroring the Supabase query builder. */
function chain(result) {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    order: vi.fn(() => query),
    maybeSingle: vi.fn(() => query),
    abortSignal: vi.fn(() => query),
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return query;
}

describe('listHeldItems', () => {
  beforeEach(() => from.mockReset());

  it('scopes the query to the office and held status, with the staff projection', async () => {
    const rows = [{ id: 'item-1', ref_code: 'BS-0001' }];
    const query = chain({ data: rows, error: null });
    from.mockReturnValue(query);
    const signal = new AbortController().signal;

    await expect(
      listHeldItems({ officeId: 'UB_SECURITY', signal }),
    ).resolves.toBe(rows);

    expect(from).toHaveBeenCalledWith('items');
    expect(query.select).toHaveBeenCalledWith(
      'id, ref_code, title, category, date_received, storage_location, description, is_cash, cash_amount, is_high_value_cash',
    );
    // #205 keeps the officer's own storage note and verification notes visible;
    // contact details and close keys are never part of this projection.
    expect(query.select.mock.calls[0][0]).not.toMatch(/contact_info|close_key/);
    expect(query.eq).toHaveBeenNthCalledWith(
      1,
      'holding_office_id',
      'UB_SECURITY',
    );
    expect(query.eq).toHaveBeenNthCalledWith(2, 'status', 'held');
    expect(query.order).toHaveBeenNthCalledWith(1, 'date_received', {
      ascending: false,
    });
    expect(query.order).toHaveBeenNthCalledWith(2, 'ref_code', {
      ascending: false,
    });
    expect(query.abortSignal).toHaveBeenCalledWith(signal);
  });

  it('returns an empty list when the database sends no rows', async () => {
    from.mockReturnValue(chain({ data: null, error: null }));

    await expect(listHeldItems({ officeId: 'UB_SECURITY' })).resolves.toEqual(
      [],
    );
  });

  it('wraps a database failure in StaffItemsError', async () => {
    from.mockReturnValue(
      chain({ data: null, error: { message: 'connection refused' } }),
    );

    await expect(
      listHeldItems({ officeId: 'UB_SECURITY' }),
    ).rejects.toMatchObject({
      name: 'StaffItemsError',
      code: 'db',
      message: 'connection refused',
    });
    await expect(
      listHeldItems({ officeId: 'UB_SECURITY' }),
    ).rejects.toBeInstanceOf(StaffItemsError);
  });
});

describe('filterHeldItems', () => {
  const items = [
    {
      id: '1',
      title: 'Blue umbrella',
      ref_code: 'BS-0001',
      category: 'Umbrella',
      description: 'serial 12345',
      storage_location: 'Locker 2, Bin B',
    },
    {
      id: '2',
      title: 'Brown wallet',
      ref_code: 'BS-0002',
      category: 'Wallet',
    },
    {
      id: '3',
      title: 'Juan Dela Cruz ID',
      ref_code: 'BS-0003',
      category: 'Documents / IDs',
    },
  ];

  it('returns the full list for an empty query', () => {
    expect(filterHeldItems(items, '')).toBe(items);
    expect(filterHeldItems(items, '   ')).toBe(items);
    expect(filterHeldItems(items, null)).toBe(items);
  });

  it('matches a title part case-insensitively after trimming', () => {
    expect(filterHeldItems(items, '  UMBRELLA ')).toEqual([items[0]]);
    expect(filterHeldItems(items, 'blue')).toEqual([items[0]]);
    expect(filterHeldItems(items, 'blue   wallet')).toEqual([]);
  });

  it('matches a reference code and a category', () => {
    expect(filterHeldItems(items, ' bs-0002 ')).toEqual([items[1]]);
    expect(filterHeldItems(items, 'documents')).toEqual([items[2]]);
    expect(filterHeldItems(items, '0003')).toEqual([items[2]]);
  });

  it('collapses repeated whitespace in the query and the item text', () => {
    expect(
      filterHeldItems([{ title: 'Blue   umbrella' }], ' blue umbrella '),
    ).toHaveLength(1);
  });

  it('does not search private notes or storage location', () => {
    expect(filterHeldItems(items, 'serial')).toEqual([]);
    expect(filterHeldItems(items, 'locker')).toEqual([]);
  });

  it('returns no rows for an unmatched query or missing list', () => {
    expect(filterHeldItems(items, 'zzz')).toEqual([]);
    expect(filterHeldItems(null, 'umbrella')).toEqual([]);
    expect(filterHeldItems(undefined, '')).toEqual([]);
  });
});

describe('filterHeldItems by received date (#239)', () => {
  const items = [
    { id: '1', title: 'Blue umbrella', ref_code: 'BS-0001', category: 'Umbrella', date_received: '2026-11-01' },
    { id: '2', title: 'Brown wallet', ref_code: 'BS-0002', category: 'Wallet', date_received: '2026-11-02' },
    { id: '3', title: 'Blue water bottle', ref_code: 'BS-0003', category: 'Bottle', date_received: '2026-11-03' },
    { id: '4', title: 'Blue cap', ref_code: 'BS-0004', category: 'Clothing', date_received: null },
  ];

  it('returns the full list when both dates are empty', () => {
    expect(filterHeldItems(items, '', {})).toBe(items);
    expect(filterHeldItems(items, '', { from: '', to: '' })).toBe(items);
    expect(filterHeldItems(items, '')).toBe(items);
  });

  it('includes both ends of the range', () => {
    expect(
      filterHeldItems(items, '', { from: '2026-11-01', to: '2026-11-02' }),
    ).toEqual([items[0], items[1]]);
  });

  it('treats the same from and to day as that one day', () => {
    expect(
      filterHeldItems(items, '', { from: '2026-11-02', to: '2026-11-02' }),
    ).toEqual([items[1]]);
  });

  it('keeps an open end when only from is set', () => {
    expect(filterHeldItems(items, '', { from: '2026-11-02' })).toEqual([
      items[1],
      items[2],
    ]);
  });

  it('keeps an open start when only to is set', () => {
    expect(filterHeldItems(items, '', { to: '2026-11-02' })).toEqual([
      items[0],
      items[1],
    ]);
  });

  it('compares the calendar day of a timestamp value', () => {
    expect(
      filterHeldItems([{ id: 't', date_received: '2026-11-02T08:30:00+08:00' }], '', {
        from: '2026-11-02',
        to: '2026-11-02',
      }),
    ).toHaveLength(1);
  });

  it('drops rows without a received date once a range is set', () => {
    expect(filterHeldItems(items, 'cap', {})).toEqual([items[3]]);
    expect(filterHeldItems(items, 'cap', { from: '2026-01-01' })).toEqual([]);
  });

  it('ignores a partial or malformed date', () => {
    expect(filterHeldItems(items, '', { from: '2026-11', to: 'soon' })).toBe(
      items,
    );
  });

  it('combines the range with the text search', () => {
    expect(
      filterHeldItems(items, 'blue', { from: '2026-11-02', to: '2026-11-03' }),
    ).toEqual([items[2]]);
    expect(
      filterHeldItems(items, ' BS-0001 ', { from: '2026-11-02' }),
    ).toEqual([]);
    expect(filterHeldItems(items, 'wallet', { to: '2026-11-02' })).toEqual([
      items[1],
    ]);
  });
});

describe('filterHeldItems high-value cash only (US-46)', () => {
  const items = [
    { id: '1', title: 'Brown envelope', is_high_value_cash: true },
    { id: '2', title: 'Blue wallet', is_high_value_cash: false },
    { id: '3', title: 'Red pouch' },
  ];

  it('keeps only flagged rows when the filter is on', () => {
    expect(filterHeldItems(items, '', {}, true)).toEqual([items[0]]);
  });

  it('combines the flag with the text search', () => {
    expect(filterHeldItems(items, 'brown', {}, true)).toEqual([items[0]]);
    expect(filterHeldItems(items, 'wallet', {}, true)).toEqual([]);
  });

  it('leaves the list untouched when the filter is off', () => {
    expect(filterHeldItems(items, '', {}, false)).toBe(items);
  });
});

describe('receivedRangeError', () => {
  const today = '2026-12-09';

  it('accepts empty, single and ordered dates up to today', () => {
    expect(receivedRangeError({}, today)).toBeNull();
    expect(receivedRangeError({ from: '', to: '' }, today)).toBeNull();
    expect(receivedRangeError({ from: '2026-11-01' }, today)).toBeNull();
    expect(receivedRangeError({ to: today }, today)).toBeNull();
    expect(
      receivedRangeError({ from: today, to: today }, today),
    ).toBeNull();
    expect(
      receivedRangeError({ from: '2026-11-01', to: '2026-11-30' }, today),
    ).toBeNull();
  });

  it('rejects a future from or to date', () => {
    expect(receivedRangeError({ from: '2026-12-10' }, today)).toMatchObject({
      field: 'from',
      message: expect.stringMatching(/future/),
    });
    expect(
      receivedRangeError({ from: '2026-12-01', to: '2026-12-10' }, today),
    ).toMatchObject({ field: 'to', message: expect.stringMatching(/future/) });
  });

  it('rejects a to date before the from date', () => {
    expect(
      receivedRangeError({ from: '2026-11-05', to: '2026-11-04' }, today),
    ).toMatchObject({
      field: 'range',
      message: expect.stringMatching(/on or after/),
    });
  });

  it('judges "future" by the Asia/Manila date by default', () => {
    // 2026-12-09 16:30 UTC is already 2026-12-10 00:30 in Manila.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-09T16:30:00Z'));
      expect(receivedRangeError({ to: '2026-12-10' })).toBeNull();
      expect(receivedRangeError({ to: '2026-12-11' })).toMatchObject({
        field: 'to',
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('isLostReportCode', () => {
  it('accepts complete LR- codes in any case, with surrounding whitespace', () => {
    expect(isLostReportCode('LR-0100')).toBe(true);
    expect(isLostReportCode('  lr-0100 ')).toBe(true);
    expect(isLostReportCode('LR-10000')).toBe(true);
  });

  it('rejects partial codes, other prefixes and free text', () => {
    expect(isLostReportCode('LR-010')).toBe(false);
    expect(isLostReportCode('LR-')).toBe(false);
    expect(isLostReportCode('LR-ABCD')).toBe(false);
    expect(isLostReportCode('BS-0100')).toBe(false);
    expect(isLostReportCode('umbrella')).toBe(false);
    expect(isLostReportCode('')).toBe(false);
    expect(isLostReportCode(null)).toBe(false);
  });
});

describe('fetchPrivateNotes', () => {
  beforeEach(() => from.mockReset());

  it('reads only the description of one item, trimmed', async () => {
    const query = chain({
      data: { description: '  red seal, torn corner \n' },
      error: null,
    });
    from.mockReturnValue(query);
    const signal = new AbortController().signal;

    await expect(fetchPrivateNotes('item-1', signal)).resolves.toBe(
      'red seal, torn corner',
    );

    expect(from).toHaveBeenCalledWith('items');
    expect(query.select).toHaveBeenCalledWith('description');
    expect(query.eq).toHaveBeenCalledWith('id', 'item-1');
    expect(query.maybeSingle).toHaveBeenCalled();
    expect(query.abortSignal).toHaveBeenCalledWith(signal);
  });

  it('returns null when RLS hides the row from this session', async () => {
    from.mockReturnValue(chain({ data: null, error: null }));
    await expect(fetchPrivateNotes('item-1')).resolves.toBeNull();
  });

  it('returns null when no notes were recorded', async () => {
    from.mockReturnValue(chain({ data: { description: '   ' }, error: null }));
    await expect(fetchPrivateNotes('item-1')).resolves.toBeNull();
  });

  it('wraps a database error', async () => {
    from.mockReturnValue(chain({ data: null, error: { message: 'boom' } }));
    await expect(fetchPrivateNotes('item-1')).rejects.toMatchObject({
      name: 'StaffItemsError',
      code: 'db',
    });
  });
});
