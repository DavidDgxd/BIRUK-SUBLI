import AxeBuilder from '@axe-core/playwright';
import { test, expect, openRoute, OFFICE } from './fixtures.js';

/*
 * #205: the office holding an item can read its private verification notes
 * after intake, on /staff/items and on /items/:id, including after a reload
 * and on a closed item's custody record. Everyone else never asks for them,
 * and the public item projection never carries them.
 */

const ITEM_ID = '77777777-7777-7777-7777-777777777777';
const NOTES = 'Red seal, torn corner, "JDC" written inside the flap';
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

function json(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

const PUBLIC_ITEM = {
  id: ITEM_ID,
  ref_code: 'BS-0501',
  title: 'Brown envelope',
  category: 'Government IDs & Documents',
  status: 'held',
  image_url: null,
  holding_office_id: OFFICE.id,
  holding_office_name: OFFICE.name,
  counter_hours: OFFICE.counter_hours,
  office_address: OFFICE.address,
  created_at: '2026-11-20T01:00:00Z',
  // US-43: get_item_public returns this only to signed-in staff.
  received_by_name: 'Rosa Reyes',
};

/**
 * Answers the direct items reads: the staff list, the cash check and the
 * notes lookup. Returns the notes requests so a test can assert on them.
 */
async function mockItems(page, { notes = NOTES, notesStatus = 200 } = {}) {
  const notesRequests = [];
  await page.route('**/rest/v1/items?**', (route) => {
    const select = new URL(route.request().url()).searchParams.get('select') ?? '';
    if (select === 'description') {
      notesRequests.push(route.request().url());
      if (notesStatus !== 200) return json(route, { message: 'boom' }, notesStatus);
      return json(route, { description: notes });
    }
    if (select.includes('storage_location')) {
      return json(route, [
        {
          id: ITEM_ID,
          ref_code: 'BS-0501',
          title: 'Brown envelope',
          category: 'Government IDs & Documents',
          date_received: '2026-11-20',
          storage_location: 'Cabinet B, shelf 2',
          description: notes,
        },
      ]);
    }
    return json(route, { is_cash: false, cash_amount: null, reward_date: null, finder_name: null });
  });
  return notesRequests;
}

function notesRegion(page) {
  return page.getByRole('region', { name: 'Private verification notes' });
}

test.describe('private notes for the holding office', () => {
  test.use({ signedInAs: 'office' });

  test('the held items list shows each item’s notes', async ({ page }) => {
    await mockItems(page);
    await openRoute(page, '/staff/items');

    const row = page.getByRole('link', { name: /Brown envelope/ });
    await expect(row).toContainText(NOTES);
    await expect(row).toContainText('Cabinet B, shelf 2');
  });

  test('the item page shows the notes, and again after a reload', async ({
    page,
    pageErrors,
  }) => {
    const notesRequests = await mockItems(page);
    await page.route('**/rest/v1/rpc/get_item_public', (route) => json(route, [PUBLIC_ITEM]));

    await openRoute(page, `/items/${ITEM_ID}`);
    await expect(notesRegion(page)).toContainText(NOTES);
    await expect(page.getByText('Received by Rosa Reyes.')).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Brown envelope' }),
    ).toBeFocused();

    await page.reload();
    await expect(notesRegion(page)).toContainText(NOTES);
    expect(notesRequests.length).toBeGreaterThanOrEqual(2);
    expect(notesRequests[0]).toContain(`id=eq.${ITEM_ID}`);
    expect(pageErrors).toEqual([]);
  });

  test('says so when no notes were recorded', async ({ page }) => {
    await mockItems(page, { notes: null });
    await page.route('**/rest/v1/rpc/get_item_public', (route) => json(route, [PUBLIC_ITEM]));

    await openRoute(page, `/items/${ITEM_ID}`);
    await expect(notesRegion(page)).toContainText('No private notes were recorded.');
  });

  test('a failed read is reported without hiding the item', async ({ page }) => {
    await mockItems(page, { notesStatus: 500 });
    await page.route('**/rest/v1/rpc/get_item_public', (route) => json(route, [PUBLIC_ITEM]));

    await openRoute(page, `/items/${ITEM_ID}`);
    await expect(notesRegion(page)).toContainText('could not load');
    await expect(page.getByRole('heading', { level: 1, name: 'Brown envelope' })).toBeVisible();
  });

  test('a closed item’s custody record shows the notes', async ({ page }) => {
    await mockItems(page);
    await page.route('**/rest/v1/rpc/get_item_public', (route) => json(route, []));
    await page.route('**/rest/v1/rpc/get_item_custody_record', (route) =>
      json(route, [
        {
          id: ITEM_ID,
          ref_code: 'BS-0501',
          title: 'Brown envelope',
          category: 'Government IDs & Documents',
          status: 'released',
          holding_office_name: OFFICE.name,
          claimant_name: 'Jose Santos',
          claimant_id_last4: '6789',
          releasing_office_name: OFFICE.name,
          released_at: '2026-11-28T02:00:00Z',
        },
      ]),
    );

    await openRoute(page, `/items/${ITEM_ID}`);
    await expect(notesRegion(page)).toContainText(NOTES);
  });

  for (const theme of ['light', 'dark']) {
    test(`the held items list with notes has no axe violations in ${theme} theme`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await mockItems(page);
      await openRoute(page, '/staff/items');
      await expect(page.getByRole('link', { name: /Brown envelope/ })).toContainText(NOTES);

      const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      expect(
        results.violations.map(
          (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
        ),
      ).toEqual([]);
    });
  }

  for (const theme of ['light', 'dark']) {
    test(`the item page has no axe violations in ${theme} theme`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await mockItems(page);
      await page.route('**/rest/v1/rpc/get_item_public', (route) => json(route, [PUBLIC_ITEM]));

      await openRoute(page, `/items/${ITEM_ID}`);
      await expect(notesRegion(page)).toContainText(NOTES);

      const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      expect(
        results.violations.map(
          (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
        ),
      ).toEqual([]);
    });
  }
});

for (const [label, role] of [
  ['a signed-out visitor', null],
  ['the central admin', 'admin'],
]) {
  test.describe(`item page for ${label}`, () => {
    test.use({ signedInAs: role });

    test('never asks for or shows the private notes', async ({ page }) => {
      const notesRequests = await mockItems(page);
      // The real RPC nulls received_by_name for anon; the admin gets it.
      const row = role
        ? PUBLIC_ITEM
        : { ...PUBLIC_ITEM, received_by_name: null };
      await page.route('**/rest/v1/rpc/get_item_public', (route) => json(route, [row]));

      await openRoute(page, `/items/${ITEM_ID}`);
      await expect(
        page.getByRole('heading', { level: 1, name: 'Brown envelope' }),
      ).toBeVisible();
      await expect(notesRegion(page)).toHaveCount(0);
      await expect(page.getByText(NOTES)).toHaveCount(0);
      if (role) {
        await expect(page.getByText('Received by Rosa Reyes.')).toBeVisible();
      } else {
        await expect(page.getByText(/Received by/)).toHaveCount(0);
      }
      expect(notesRequests).toEqual([]);
    });
  });
}
