import { beforeEach, describe, expect, it, vi } from 'vitest';

const { from } = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock('./supabase.js', () => ({ supabase: { from } }));

import { fetchPrivateNotes, listHeldItems } from './staffItems.js';

function chain(result) {
  const query = {
    select: vi.fn(() => query),
    order: vi.fn(() => query),
    eq: vi.fn(() => query),
    maybeSingle: vi.fn(() => query),
    abortSignal: vi.fn(() => query),
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return query;
}

describe('listHeldItems', () => {
  beforeEach(() => from.mockReset());

  it('includes the private verification notes in the staff projection (#205)', async () => {
    const query = chain({ data: [], error: null });
    from.mockReturnValue(query);

    await listHeldItems({ officeId: 'UB_SECURITY' });

    expect(from).toHaveBeenCalledWith('items');
    const columns = query.select.mock.calls[0][0].split(',').map((c) => c.trim());
    expect(columns).toContain('description');
    expect(columns).toContain('storage_location');
    expect(query.eq).toHaveBeenCalledWith('holding_office_id', 'UB_SECURITY');
    expect(query.eq).toHaveBeenCalledWith('status', 'held');
  });
});

describe('fetchPrivateNotes', () => {
  beforeEach(() => from.mockReset());

  it('reads only the description of one item, trimmed', async () => {
    const query = chain({ data: { description: '  red seal, torn corner \n' }, error: null });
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
