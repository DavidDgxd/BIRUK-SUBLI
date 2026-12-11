import { test, expect, openRoute } from './fixtures.js';

const ITEMS = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    ref_code: 'BS-0001',
    title: 'Blue umbrella',
    category: 'Umbrella',
    date_received: '2026-11-01',
    storage_location: 'Locker 2, Bin B',
    description: 'serial 12345',
    is_high_value_cash: false,
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    ref_code: 'BS-0002',
    title: 'Brown wallet',
    category: 'Wallet',
    date_received: '2026-11-02',
    storage_location: 'Locker 1, Bin A',
    is_high_value_cash: false,
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    ref_code: 'BS-0003',
    title: 'Juan Dela Cruz ID',
    category: 'Government IDs & Documents',
    date_received: '2026-11-03',
    storage_location: null,
    is_high_value_cash: false,
  },
  {
    id: '44444444-4444-4444-8444-444444444444',
    ref_code: 'BS-0004',
    title: 'Cash envelope',
    category: 'Cash',
    date_received: '2026-11-04',
    storage_location: 'Safe 1',
    is_high_value_cash: true,
  },
];

const FOUND_REPORT = {
  ref_code: 'LR-0100',
  description: 'Blue backpack with a logo',
  area_route: 'Session Road',
  date_lost: '2026-11-10',
  status: 'open',
  // A stale deployment could still send this; the UI must not render it.
  contact_info: '0917 000 0000',
};

async function mockHeldItems(page) {
  const requests = [];
  await page.route('**/rest/v1/items**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/rest/v1/items') return route.fallback();

    requests.push(url);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ITEMS),
    });
  });
  return requests;
}

async function mockLookup(page, handler) {
  const calls = [];
  await page.route(
    '**/rest/v1/rpc/staff_lookup_lost_report',
    async (route) => {
      const body = route.request().postDataJSON();
      calls.push(body);
      const reply = await handler(body, calls.length);
      return route.fulfill({
        status: reply.status ?? 200,
        contentType: 'application/json',
        body: JSON.stringify(reply.body),
      });
    },
  );
  return calls;
}

function searchBox(page) {
  return page.getByRole('searchbox', {
    name: 'Search held items and lost-report codes',
  });
}

test.describe('staff dashboard search (US-42)', () => {
  test.use({ signedInAs: 'office' });

  test('filters held items by title and reference code, then clears', async ({
    page,
    pageErrors,
  }) => {
    const itemRequests = await mockHeldItems(page);
    const lookups = await mockLookup(page, () => ({ body: [] }));

    await openRoute(page, '/staff/items');

    await expect(
      page.getByLabel('Search held items and lost-report codes'),
    ).toHaveCount(1);
    await expect(page.locator('.staff-item')).toHaveCount(4);

    // The list is still the office-scoped, held-only projection.
    const listUrl = itemRequests[0];
    expect(listUrl.searchParams.get('holding_office_id')).toBe(
      'eq.UB_SECURITY',
    );
    expect(listUrl.searchParams.get('status')).toBe('eq.held');
    const select = listUrl.searchParams.get('select');
    expect(select).toContain('ref_code');
    expect(select).toContain('title');
    expect(select).toContain('category');
    // #205 keeps the officer's own storage note and verification notes on the
    // row. They are never search keys and contact details are never selected.
    expect(select).toContain('storage_location');
    expect(select).toContain('description');
    expect(select).toContain('is_high_value_cash');
    expect(select).not.toContain('contact_info');

    // The row shows the storage note and the private verification notes.
    await expect(page.locator('.staff-items')).toContainText('Locker 2, Bin B');
    await expect(page.locator('.staff-items')).toContainText('serial 12345');
    await expect(page.locator('.staff-items')).toContainText('Private notes:');

    const search = searchBox(page);
    await search.fill('  UMBRELLA ');
    await expect(page.locator('.staff-item')).toHaveCount(1);
    await expect(page.locator('.staff-item')).toContainText('Blue umbrella');
    await expect(page.locator('.staff-item')).not.toContainText(
      'Brown wallet',
    );

    await search.fill('bs-0002');
    await expect(page.locator('.staff-item')).toHaveCount(1);
    await expect(page.locator('.staff-item')).toContainText('Brown wallet');

    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(page.locator('.staff-item')).toHaveCount(4);
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();

    // Filtering is local; no lost-report lookup should have run.
    expect(lookups).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('filters to high-value cash and badges the row', async ({ page }) => {
    await mockHeldItems(page);
    await mockLookup(page, () => ({ body: [] }));

    await openRoute(page, '/staff/items');
    await expect(page.locator('.staff-item')).toHaveCount(4);

    const toggle = page.getByLabel('High value cash only');
    await toggle.check();

    const row = page
      .locator('.staff-item')
      .filter({ hasText: 'Cash envelope' });
    await expect(page.locator('.staff-item')).toHaveCount(1);
    await expect(row).toBeVisible();
    await expect(row.getByText('High value', { exact: true })).toBeVisible();

    await toggle.uncheck();
    await expect(page.locator('.staff-item')).toHaveCount(4);
  });

  test('looks up a lost-report code and hands it to the close panel', async ({
    page,
    pageErrors,
  }) => {
    await mockHeldItems(page);
    const lookups = await mockLookup(page, (body) => ({
      body: body.p_ref_code === 'LR-0100' ? [FOUND_REPORT] : [],
    }));

    await openRoute(page, '/staff/items');

    const search = searchBox(page);
    await search.pressSequentially('lr-0100', { delay: 40 });

    const report = page.locator('.staff-lost');
    await expect(
      report.getByRole('heading', { name: 'Lost report' }),
    ).toBeVisible();
    await expect(report).toContainText('LR-0100');
    await expect(report).toContainText('Blue backpack with a logo');
    await expect(report).toContainText('Session Road');
    await expect(report).toContainText('open');
    await expect(report).not.toContainText('0917 000 0000');

    // Debouncing collapses the typed code into one RPC call.
    expect(lookups).toEqual([{ p_ref_code: 'LR-0100' }]);

    await page.getByRole('button', { name: 'Open close panel' }).click();
    const closeInput = page.getByLabel('Student or visitor reference code');
    await expect(closeInput).toHaveValue('LR-0100');
    await expect(closeInput).toBeFocused();

    // Clearing the search restores the full held list and hides the report.
    await search.fill('');
    await expect(report).toHaveCount(0);
    await expect(page.locator('.staff-item')).toHaveCount(4);

    expect(pageErrors).toEqual([]);
  });

  test('shows a neutral state for an unknown lost-report code', async ({
    page,
  }) => {
    await mockHeldItems(page);
    const lookups = await mockLookup(page, () => ({ body: [] }));

    await openRoute(page, '/staff/items');
    await searchBox(page).fill('LR-9999');

    await expect(
      page.getByText('No lost report found for that reference code.'),
    ).toBeVisible();
    await expect(page.locator('.staff-lost')).toHaveCount(0);
    await expect(page.getByText('No matches found')).toHaveCount(0);
    expect(lookups).toEqual([{ p_ref_code: 'LR-9999' }]);
  });

  test('shows a no-match state for unrelated text without an RPC', async ({
    page,
  }) => {
    await mockHeldItems(page);
    const lookups = await mockLookup(page, () => ({ body: [] }));

    await openRoute(page, '/staff/items');
    await searchBox(page).fill('zzz');

    await expect(page.getByText('No matches found')).toBeVisible();
    await expect(page.getByText('No lost report found')).toHaveCount(0);
    expect(lookups).toEqual([]);
  });

  test('never matches private notes or storage location', async ({ page }) => {
    await mockHeldItems(page);
    const lookups = await mockLookup(page, () => ({ body: [] }));

    await openRoute(page, '/staff/items');
    const search = searchBox(page);

    await search.fill('locker');
    await expect(page.getByText('No matches found')).toBeVisible();
    await expect(page.locator('.staff-item')).toHaveCount(0);

    await search.fill('serial');
    await expect(page.getByText('No matches found')).toBeVisible();
    await expect(page.locator('.staff-item')).toHaveCount(0);

    // Neither field is a search key, so no lookup is attempted either.
    expect(lookups).toEqual([]);
  });

  test('recovers from a failed lost-report lookup', async ({ page }) => {
    await mockHeldItems(page);
    const lookups = await mockLookup(page, (_body, call) =>
      call === 1
        ? { status: 500, body: { message: 'boom' } }
        : { body: [FOUND_REPORT] },
    );

    await openRoute(page, '/staff/items');
    await searchBox(page).fill('LR-0100');

    const error = page
      .locator('section.state--error')
      .filter({ hasText: 'lost report' });
    await expect(error).toContainText('Could not look up the lost report');
    await expect(error).toContainText(
      'We could not look up that report right now.',
    );

    await error.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('.staff-lost')).toContainText(
      'Blue backpack with a logo',
    );
    expect(lookups).toHaveLength(2);
  });
});
