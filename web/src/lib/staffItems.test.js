import { beforeEach, describe, expect, it, vi } from 'vitest';

const { from } = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock('./supabase.js', () => ({ supabase: { from } }));

import {
  StaffItemsError,
  filterHeldItems,
  isLostReportCode,
  listHeldItems,
} from './staffItems.js';

/** A thenable chain mirroring the Supabase query builder. */
function queryBuilder(result) {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    order: vi.fn(() => builder),
    abortSignal: vi.fn(() => builder),
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return builder;
}

describe('listHeldItems', () => {
  beforeEach(() => from.mockReset());

  it('scopes the query to the office and held status, with a safe projection', async () => {
    const rows = [{ id: 'item-1', ref_code: 'BS-0001' }];
    const builder = queryBuilder({ data: rows, error: null });
    from.mockReturnValue(builder);
    const signal = new AbortController().signal;

    await expect(
      listHeldItems({ officeId: 'UB_SECURITY', signal }),
    ).resolves.toBe(rows);

    expect(from).toHaveBeenCalledWith('items');
    expect(builder.select).toHaveBeenCalledWith(
      'id, ref_code, title, category, date_received',
    );
    expect(builder.select.mock.calls[0][0]).not.toMatch(
      /description|contact_info|close_key|storage_location/,
    );
    expect(builder.eq).toHaveBeenNthCalledWith(
      1,
      'holding_office_id',
      'UB_SECURITY',
    );
    expect(builder.eq).toHaveBeenNthCalledWith(2, 'status', 'held');
    expect(builder.order).toHaveBeenNthCalledWith(1, 'date_received', {
      ascending: false,
    });
    expect(builder.order).toHaveBeenNthCalledWith(2, 'ref_code', {
      ascending: false,
    });
    expect(builder.abortSignal).toHaveBeenCalledWith(signal);
  });

  it('returns an empty list when the database sends no rows', async () => {
    from.mockReturnValue(queryBuilder({ data: null, error: null }));

    await expect(listHeldItems({ officeId: 'UB_SECURITY' })).resolves.toEqual(
      [],
    );
  });

  it('wraps a database failure in StaffItemsError', async () => {
    from.mockReturnValue(
      queryBuilder({ data: null, error: { message: 'connection refused' } }),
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
    expect(filterHeldItems([{ title: 'Blue   umbrella' }], ' blue umbrella ')).toHaveLength(1);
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
