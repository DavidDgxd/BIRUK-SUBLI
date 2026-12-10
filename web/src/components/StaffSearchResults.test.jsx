import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import StaffSearchResults, {
  describeReceivedRange,
} from './StaffSearchResults.jsx';

const items = [
  {
    id: 'item-1',
    ref_code: 'BS-0001',
    title: 'Blue umbrella',
    category: 'Umbrella',
    date_received: '2026-11-01',
    storage_location: 'Locker 2, Bin B',
    description: 'serial 12345',
  },
  {
    id: 'item-2',
    ref_code: 'BS-0002',
    title: 'Brown wallet',
    category: 'Wallet',
    date_received: '2026-11-02',
  },
];

const lostReport = {
  refCode: 'LR-0100',
  description: 'Blue backpack with a logo',
  areaRoute: 'Session Road',
  dateLost: '2026-11-10',
  status: 'open',
};

function render(props = {}) {
  return renderToStaticMarkup(
    <MemoryRouter>
      <StaffSearchResults
        officeName="University of Baguio Security Office"
        items={items}
        matches={items}
        {...props}
      />
    </MemoryRouter>,
  );
}

describe('StaffSearchResults', () => {
  it('shows the full held-items list and links each row for an empty query', () => {
    const html = render();

    expect(html).toContain('2 held items');
    expect(html).toContain('Blue umbrella');
    expect(html).toContain('Brown wallet');
    expect(html).toContain('href="/items/item-1"');
    expect(html).toContain('href="/items/item-2"');
    // #205 keeps the officer's own storage note and verification notes on the
    // row; neither is a search key.
    expect(html).toContain('Locker 2, Bin B');
    expect(html).toContain('serial 12345');
    expect(html).toContain('Private notes:');
  });

  it('shows distinct loading and load-error states', () => {
    expect(render({ items: null, matches: [], loading: true })).toContain(
      'Loading held items',
    );

    const error = render({
      items: [],
      matches: [],
      loadError: 'We could not load your held items right now.',
    });
    expect(error).toContain('Could not load held items');
    expect(error).toContain('Try again');
  });

  it('shows the empty-office state with the intake action', () => {
    const html = render({ items: [], matches: [] });

    expect(html).toContain('No items held right now');
    expect(html).toContain('Log an item');
    expect(html).toContain('href="/staff/intake"');
  });

  it('renders only matching held items with a query-specific count', () => {
    const html = render({
      query: 'umbrella',
      matches: [items[0]],
    });

    expect(html).toContain('1 held item matching');
    expect(html).toContain('Blue umbrella');
    expect(html).not.toContain('Brown wallet');
  });

  it('shows a neutral no-match state for a non-code query', () => {
    const html = render({ query: 'zzz', matches: [] });

    expect(html).toContain('No matches found');
    expect(html).toContain('No held item matches');
    expect(html).not.toContain('No lost report found');
  });

  it('renders a found lost report without private fields', () => {
    const html = render({
      query: 'LR-0100',
      matches: [],
      lostCode: true,
      lostStatus: 'found',
      lostReport: {
        ...lostReport,
        contactInfo: '0917 000 0000',
      },
    });

    expect(html).toContain('Lost report');
    expect(html).toContain('LR-0100');
    expect(html).toContain('Blue backpack with a logo');
    expect(html).toContain('Session Road');
    expect(html).toContain('open');
    expect(html).toContain('Open close panel');
    expect(html).not.toContain('0917 000 0000');
    expect(html).not.toContain('No matches found');
  });

  it('shows the neutral state for an unknown lost-report code', () => {
    const html = render({
      query: 'LR-9999',
      matches: [],
      lostCode: true,
      lostStatus: 'not-found',
    });

    expect(html).toContain('No lost report found for that reference code.');
    expect(html).not.toContain('No matches found');
  });

  it('shows loading and error states for the lost-report lookup', () => {
    expect(
      render({
        query: 'LR-0100',
        matches: [],
        lostCode: true,
        lostStatus: 'loading',
      }),
    ).toContain('Looking up lost report');

    const error = render({
      query: 'LR-0100',
      matches: [],
      lostCode: true,
      lostStatus: 'error',
      lostError: 'We could not look up that report right now.',
      onRetryLookup: vi.fn(),
    });
    expect(error).toContain('Could not look up the lost report');
    expect(error).toContain('We could not look up that report right now.');
    expect(error).toContain('Try again');
  });
  it('describes an applied received-date range (#239)', () => {
    expect(describeReceivedRange('', '')).toBe('');
    expect(describeReceivedRange('2026-11-01', '2026-11-02')).toBe(
      'from 1 Nov 2026 to 2 Nov 2026',
    );
    expect(describeReceivedRange('2026-11-02', '2026-11-02')).toBe(
      'on 2 Nov 2026',
    );
    expect(describeReceivedRange('2026-11-02', '')).toBe(
      'on or after 2 Nov 2026',
    );
    expect(describeReceivedRange('', '2026-11-02')).toBe(
      'on or before 2 Nov 2026',
    );
  });

  it('lists items in a date range without search text', () => {
    const html = render({
      receivedFrom: '2026-11-02',
      receivedTo: '2026-11-02',
      matches: [items[1]],
    });

    expect(html).toContain('aria-label="Held items received on 2 Nov 2026"');
    expect(html).toContain('1 held item received on 2 Nov 2026');
    expect(html).toContain('Brown wallet');
    expect(html).not.toContain('Blue umbrella');
  });

  it('names both the text and the range in the count', () => {
    const html = render({
      query: 'wallet',
      receivedFrom: '2026-11-01',
      matches: [items[1]],
    });

    expect(html).toContain(
      '1 held item matching “wallet” received on or after 1 Nov 2026',
    );
  });

  it('shows a no-match state when the range excludes every held item', () => {
    const datesOnly = render({ receivedTo: '2026-10-01', matches: [] });
    expect(datesOnly).toContain('No matches found');
    expect(datesOnly).toContain(
      'No held item was received on or before 1 Oct 2026.',
    );
    expect(datesOnly).not.toContain('No items held right now');

    const withText = render({
      query: 'wallet',
      receivedFrom: '2026-11-03',
      matches: [],
    });
    expect(withText).toContain(
      'No held item matching “wallet” was received on or after 3 Nov 2026.',
    );
  });

  it('keeps the empty-office state when only dates are set', () => {
    const html = render({
      items: [],
      matches: [],
      receivedFrom: '2026-11-01',
    });

    expect(html).toContain('No items held right now');
    expect(html).not.toContain('No matches found');
  });

  it('keeps loading distinct from no-match while dates are set', () => {
    const html = render({
      items: null,
      matches: [],
      loading: true,
      receivedFrom: '2026-11-01',
    });

    expect(html).toContain('Loading held items');
    expect(html).not.toContain('No matches found');
    expect(html).not.toContain('No items held right now');
  });
});
