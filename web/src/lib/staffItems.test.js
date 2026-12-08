import { beforeEach, describe, expect, it, vi } from 'vitest';

const { from } = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock('./supabase.js', () => ({ supabase: { from } }));

import {
  StaffItemsError,
  fetchPrivateNotes,
  filterHeldItems,
  isLostReportCode,
  listHeldItems,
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
      'id, ref_code, title, category, date_received, storage_location, description',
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
