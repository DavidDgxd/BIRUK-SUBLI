import { test, expect, openRoute, OFFICE } from './fixtures.js';

/*
 * Transferring custody from /items/:id reloads the item, which unmounts the
 * form whose button had focus. Focus moves to the confirmation, not back to
 * the item heading (#173 review).
 */

const ITEM_ID = '99999999-9999-9999-9999-999999999999';
const LIBRARY = { id: 'UB_LIBRARY', name: 'University of Baguio Library' };

function json(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

function publicItem(holder) {
  return {
    id: ITEM_ID,
    ref_code: 'BS-0401',
    title: 'Blue umbrella',
    category: 'Umbrella',
    status: 'held',
    image_url: null,
    holding_office_id: holder.id,
    holding_office_name: holder.name,
    counter_hours: OFFICE.counter_hours,
    office_address: OFFICE.address,
    created_at: '2026-11-20T01:00:00Z',
  };
}

test.describe('transfer custody from the item page', () => {
  test.use({ signedInAs: 'office' });

  test('moves focus to the confirmation, not back to the heading', async ({
    page,
    pageErrors,
  }) => {
    let transferred = false;
    const transferCalls = [];

    await page.route('**/rest/v1/rpc/get_item_public', (route) =>
      json(route, [publicItem(transferred ? LIBRARY : OFFICE)]),
    );
    await page.route('**/rest/v1/items?**', (route) =>
      json(route, { is_cash: false, cash_amount: null, reward_date: null, finder_name: null }),
    );
    // The transfer picker lists every active office; the signed-in office's
    // own lookup still goes to the shared fixture.
    await page.route('**/rest/v1/offices*', (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.has('auth_user_id')) return route.fallback();
      return json(route, [OFFICE, LIBRARY]);
    });
    await page.route('**/rest/v1/rpc/transfer_item_custody', (route) => {
      transferCalls.push(route.request().postDataJSON());
      transferred = true;
      return json(route, null);
    });

    await openRoute(page, `/items/${ITEM_ID}`);
    const heading = page.getByRole('heading', { level: 1, name: 'Blue umbrella' });
    await expect(heading).toBeFocused();

    await page.getByText('Move item to another office').click();
    await page.getByLabel('New holding office').selectOption(LIBRARY.id);
    await page.getByRole('button', { name: 'Update holding office' }).click();

    const confirmation = page
      .getByRole('status')
      .filter({ hasText: `Custody updated. ${LIBRARY.name} now holds this item.` });
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toBeFocused();
    await expect(heading).not.toBeFocused();
    expect(transferCalls).toHaveLength(1);
    expect(pageErrors).toEqual([]);
  });
});
