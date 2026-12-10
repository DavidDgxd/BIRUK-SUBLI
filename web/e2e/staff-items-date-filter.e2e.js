import { test, expect, openRoute } from './fixtures.js';

/*
 * #239: "Received from" / "Received to" beside the dashboard search (US-42).
 * The dates narrow the already loaded, office-scoped held list in the client,
 * so these tests also check that changing them never re-queries the items.
 */

const ITEMS = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    ref_code: 'BS-0001',
    title: 'Blue umbrella',
    category: 'Umbrella',
    date_received: '2026-11-01',
    storage_location: 'Locker 2, Bin B',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    ref_code: 'BS-0002',
    title: 'Brown wallet',
    category: 'Wallet',
    date_received: '2026-11-02',
    storage_location: 'Locker 1, Bin A',
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    ref_code: 'BS-0003',
    title: 'Blue water bottle',
    category: 'Bottle',
    date_received: '2026-11-03',
    storage_location: null,
  },
];

// 04:00 UTC on Nov 4 is noon on Nov 4 in Manila, so Nov 5 is in the future.
const NOW = new Date('2026-11-04T04:00:00Z');

async function mockHeldItems(page, rows = ITEMS) {
  const requests = [];
  await page.route('**/rest/v1/items?**', (route) => {
    const url = new URL(route.request().url());
    const select = url.searchParams.get('select') ?? '';
    if (url.pathname !== '/rest/v1/items' || !select.includes('ref_code')) {
      return route.fallback();
    }

    requests.push(url);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(rows),
    });
  });
  return requests;
}

function controls(page) {
  return {
    search: page.getByRole('searchbox', {
      name: 'Search held items and lost-report codes',
    }),
    from: page.getByLabel('Received from'),
    to: page.getByLabel('Received to'),
    clear: page.getByRole('button', { name: 'Clear dates' }),
    rows: page.locator('.staff-item'),
    count: page.locator('.staff-items .results__count'),
  };
}

test.describe('staff dashboard received-date filter (#239)', () => {
  test.use({ signedInAs: 'office' });

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(NOW);
  });

  test('narrows the held list to a date range, then clears', async ({
    page,
    pageErrors,
  }) => {
    const requests = await mockHeldItems(page);
    await openRoute(page, '/staff/items');
    const ui = controls(page);

    await expect(ui.rows).toHaveCount(3);
    await expect(ui.clear).toBeDisabled();
    // Pickers cannot offer a date after today's Manila date.
    await expect(ui.from).toHaveAttribute('max', '2026-11-04');
    await expect(ui.to).toHaveAttribute('max', '2026-11-04');

    // A same-day range includes that day.
    await ui.from.fill('2026-11-02');
    await ui.to.fill('2026-11-02');
    await expect(ui.rows).toHaveCount(1);
    await expect(ui.rows).toContainText('Brown wallet');
    await expect(ui.count).toHaveText('1 held item received on 2 Nov 2026');
    await expect(
      page.getByRole('region', { name: 'Held items received on 2 Nov 2026' }),
    ).toBeVisible();

    // Both ends are inclusive.
    await ui.from.fill('2026-11-01');
    await expect(ui.rows).toHaveCount(2);
    await expect(ui.rows.nth(0)).toContainText('Blue umbrella');
    await expect(ui.rows.nth(1)).toContainText('Brown wallet');

    // One end alone is an open range.
    await ui.to.fill('');
    await ui.from.fill('2026-11-02');
    await expect(ui.rows).toHaveCount(2);
    await expect(ui.count).toHaveText(
      '2 held items received on or after 2 Nov 2026',
    );

    await ui.clear.click();
    await expect(ui.rows).toHaveCount(3);
    await expect(ui.from).toHaveValue('');
    await expect(ui.to).toHaveValue('');
    await expect(ui.from).toBeFocused();
    await expect(ui.clear).toBeDisabled();
    await expect(ui.count).toHaveText('3 held items');

    // Filtering is local: the list was fetched once.
    expect(requests).toHaveLength(1);
    expect(pageErrors).toEqual([]);
  });

  test('combines the range with the text search', async ({ page }) => {
    await mockHeldItems(page);
    await openRoute(page, '/staff/items');
    const ui = controls(page);

    await ui.search.fill('blue');
    await expect(ui.rows).toHaveCount(2);

    await ui.to.fill('2026-11-02');
    await expect(ui.rows).toHaveCount(1);
    await expect(ui.rows).toContainText('Blue umbrella');
    await expect(ui.count).toHaveText(
      '1 held item matching “blue” received on or before 2 Nov 2026',
    );

    // Clearing the dates keeps the text search applied.
    await ui.clear.click();
    await expect(ui.search).toHaveValue('blue');
    await expect(ui.rows).toHaveCount(2);

    // Clearing the search keeps the dates applied.
    await ui.from.fill('2026-11-03');
    await expect(ui.rows).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(ui.rows).toHaveCount(1);
    await expect(ui.rows).toContainText('Blue water bottle');
  });

  test('shows an inline error for an impossible or future range', async ({
    page,
  }) => {
    await mockHeldItems(page);
    await openRoute(page, '/staff/items');
    const ui = controls(page);

    await ui.from.fill('2026-11-03');
    await ui.to.fill('2026-11-01');

    const error = page.locator('.staff-search .form-error');
    await expect(error).toHaveText(
      'The “Received to” date must be on or after “Received from”.',
    );
    // Only "Received to", the field the message is about, is marked and
    // described by the error.
    await expect(ui.to).toHaveAttribute('aria-invalid', 'true');
    await expect(ui.from).not.toHaveAttribute('aria-invalid', 'true');
    const errorId = await error.getAttribute('id');
    await expect(ui.to).toHaveAttribute(
      'aria-describedby',
      new RegExp(`\\b${errorId}\\b`),
    );
    await expect(ui.from).not.toHaveAttribute(
      'aria-describedby',
      new RegExp(`\\b${errorId}\\b`),
    );
    await expect(ui.to).toHaveAccessibleDescription(
      /must be on or after “Received from”/,
    );
    // The impossible range is not applied: the full list stays in view.
    await expect(ui.rows).toHaveCount(3);

    // Fixing it removes the error and applies the range.
    await ui.to.fill('2026-11-03');
    await expect(error).toHaveCount(0);
    await expect(ui.to).not.toHaveAttribute('aria-invalid', 'true');
    await expect(ui.rows).toHaveCount(1);

    // A day after today's Manila date is rejected on the field that has it.
    await ui.to.fill('');
    await ui.from.fill('2026-11-05');
    await expect(error).toHaveText(
      'The “Received from” date cannot be in the future.',
    );
    await expect(ui.from).toHaveAttribute('aria-invalid', 'true');
    await expect(ui.to).not.toHaveAttribute('aria-invalid', 'true');
    await expect(ui.from).toHaveAccessibleDescription(
      /cannot be in the future/,
    );
    await expect(ui.to).not.toHaveAccessibleDescription(
      /cannot be in the future/,
    );

    await ui.clear.click();
    await expect(error).toHaveCount(0);
    await expect(ui.rows).toHaveCount(3);
  });

  test('keeps no-match and empty-office states distinct', async ({ page }) => {
    await mockHeldItems(page);
    await openRoute(page, '/staff/items');
    const ui = controls(page);

    await ui.to.fill('2026-10-31');
    await expect(page.getByText('No matches found')).toBeVisible();
    await expect(
      page.getByText('No held item was received on or before 31 Oct 2026.'),
    ).toBeVisible();
    await expect(page.getByText('No items held right now')).toHaveCount(0);
    await expect(ui.rows).toHaveCount(0);
  });

  test('shows the empty-office state when nothing is held', async ({
    page,
  }) => {
    await mockHeldItems(page, []);
    await openRoute(page, '/staff/items');
    const ui = controls(page);

    await expect(page.getByText('No items held right now')).toBeVisible();
    await ui.from.fill('2026-11-01');
    await expect(page.getByText('No items held right now')).toBeVisible();
    await expect(page.getByText('No matches found')).toHaveCount(0);
  });

  test('does not scroll sideways with the filter shown', async ({ page }) => {
    await mockHeldItems(page);
    await openRoute(page, '/staff/items');
    const ui = controls(page);
    await ui.from.fill('2026-11-03');
    await ui.to.fill('2026-11-01');
    await expect(page.locator('.staff-search .form-error')).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
