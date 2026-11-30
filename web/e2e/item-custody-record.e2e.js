import AxeBuilder from '@axe-core/playwright';
import { test, expect, openRoute, OFFICE } from './fixtures.js';

/*
 * #158 (US-34): the holding office can reload a paid-out or released item and
 * still read its custody record. The public view stays a 404, and so does
 * every other session: the server refuses them with 42501.
 */

const ITEM_ID = '88888888-8888-8888-8888-888888888888';
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const BASE = {
  id: ITEM_ID,
  ref_code: 'BS-0301',
  title: 'Envelope of cash',
  category: 'Cash',
  holding_office_name: OFFICE.name,
  finder_payout_name: null,
  finder_payout_id_type: null,
  finder_payout_id_last4: null,
  finder_payout_receipt_no: null,
  finder_payout_amount: null,
  finder_payout_office_name: null,
  finder_payout_at: null,
  claimant_name: null,
  claimant_id_last4: null,
  releasing_office_name: null,
  released_at: null,
  pending_payout_cancelled_at: null,
  pending_payout_cancelled_office_name: null,
  pending_payout_cancel_reason: null,
  one_tenth_reward_amount: null,
  one_tenth_reward_receipt_no: null,
};

const PAID_OUT = {
  ...BASE,
  status: 'paid_to_finder',
  finder_payout_name: 'Ana Reyes',
  finder_payout_id_type: 'Student ID',
  finder_payout_id_last4: '0042',
  finder_payout_receipt_no: 'OR-719-0088',
  finder_payout_amount: 1250.5,
  finder_payout_office_name: OFFICE.name,
  // 14:05 on 29 Nov 2026 in Manila.
  finder_payout_at: '2026-11-29T06:05:00Z',
};

const OWNER_CLAIM = {
  ...BASE,
  status: 'released',
  claimant_name: 'Jose Santos',
  claimant_id_last4: '6789',
  releasing_office_name: OFFICE.name,
  released_at: '2026-11-28T02:00:00Z',
  pending_payout_cancelled_at: '2026-11-28T02:00:00Z',
  pending_payout_cancelled_office_name: OFFICE.name,
  pending_payout_cancel_reason: 'Owner claimed after the reward date',
  one_tenth_reward_amount: 125.05,
  one_tenth_reward_receipt_no: 'OR-720-0012',
};

function json(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

/** The public lookup is a 404; the custody RPC answers with `respond`. */
async function openClosedItem(page, respond) {
  const custodyCalls = [];
  await page.route('**/rest/v1/rpc/get_item_public', (route) => json(route, []));
  await page.route('**/rest/v1/rpc/get_item_custody_record', (route) => {
    custodyCalls.push(route.request().postDataJSON());
    return respond(route);
  });
  await openRoute(page, `/items/${ITEM_ID}`);
  return custodyCalls;
}

test.describe('holding office reloads a closed item', () => {
  test.use({ signedInAs: 'office' });

  test('shows the finder payout receipt instead of a 404', async ({
    page,
    pageErrors,
  }) => {
    const calls = await openClosedItem(page, (route) => json(route, [PAID_OUT]));

    expect(calls).toEqual([{ p_item_id: ITEM_ID }]);
    const heading = page.getByRole('heading', { level: 1, name: 'Envelope of cash' });
    await expect(heading).toBeVisible();
    // Focus moves to the record's heading once it replaces the loading state.
    await expect(heading).toBeFocused();
    await expect(page.getByText('Paid to finder')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Item not found' })).toHaveCount(0);

    const receipt = page.getByRole('region', { name: 'Finder payout recorded' });
    await expect(receipt).toContainText('Ana Reyes');
    await expect(receipt).toContainText('Student ID ••••0042');
    await expect(receipt).toContainText('OR-719-0088');
    await expect(receipt).toContainText('1,250.50');
    await expect(receipt).toContainText(OFFICE.name);
    await expect(receipt).toContainText('29 Nov 2026, 14:05');

    // The record is read-only: no counter controls come back after a reload.
    await expect(
      page.getByRole('form', { name: 'Release item to claimant' }),
    ).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  test('shows the Art. 720 record for a past-due owner claim', async ({ page }) => {
    await openClosedItem(page, (route) => json(route, [OWNER_CLAIM]));

    const record = page.getByRole('region', { name: 'Released to owner' });
    await expect(record).toContainText('Jose Santos');
    await expect(record).toContainText('••••6789');
    await expect(
      record.getByRole('heading', { name: 'Owner claim after the reward date (Art. 720)' }),
    ).toBeVisible();
    await expect(record).toContainText('Owner claimed after the reward date');
    await expect(record).toContainText('125.05');
    await expect(record).toContainText('OR-720-0012');
    await expect(
      page.getByRole('region', { name: 'Finder payout recorded' }),
    ).toHaveCount(0);
  });

  test('shows the public 404 when another office is refused', async ({ page }) => {
    await openClosedItem(page, (route) =>
      json(route, { code: '42501', message: 'Only the holding office.' }, 403),
    );

    await expect(page.getByRole('heading', { name: 'Item not found' })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Finder payout recorded' }),
    ).toHaveCount(0);
  });

  test('shows the public 404 for an item with no closed record', async ({ page }) => {
    await openClosedItem(page, (route) => json(route, []));
    await expect(page.getByRole('heading', { name: 'Item not found' })).toBeVisible();
  });

  test('offers a retry when the record cannot load', async ({ page }) => {
    let fail = true;
    const calls = await openClosedItem(page, (route) =>
      fail
        ? json(route, { code: 'XX000', message: 'database unavailable' }, 500)
        : json(route, [PAID_OUT]),
    );

    await expect(
      page.getByRole('heading', { name: 'Something went wrong' }),
    ).toBeVisible();
    fail = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(
      page.getByRole('region', { name: 'Finder payout recorded' }),
    ).toBeVisible();
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  test('fits the viewport without sideways scrolling', async ({ page }) => {
    await openClosedItem(page, (route) => json(route, [OWNER_CLAIM]));
    await expect(page.getByRole('region', { name: 'Released to owner' })).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  for (const theme of ['light', 'dark']) {
    test(`has no axe violations in ${theme} theme`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await openClosedItem(page, (route) => json(route, [OWNER_CLAIM]));
      await expect(page.getByRole('region', { name: 'Released to owner' })).toBeVisible();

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
  test.describe(`closed item for ${label}`, () => {
    test.use({ signedInAs: role });

    test('stays a 404 and never asks for the custody record', async ({ page }) => {
      const calls = await openClosedItem(page, (route) => json(route, [PAID_OUT]));

      await expect(page.getByRole('heading', { name: 'Item not found' })).toBeVisible();
      await expect(page.getByText('Ana Reyes')).toHaveCount(0);
      expect(calls).toHaveLength(0);
    });
  });
}
