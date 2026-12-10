import AxeBuilder from '@axe-core/playwright';
import { test, expect, openRoute, OFFICE } from './fixtures.js';

/*
 * #229: right after Confirm release, the page shows the stored release record
 * (claimant, masked ID, releasing office, release time) without a reload. The
 * release RPC returns nothing, so the page reads the record back from
 * get_item_custody_record, the same call a reload makes.
 */

const ITEM_ID = '99999999-9999-9999-9999-999999999999';
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const RELEASED = {
  id: ITEM_ID,
  ref_code: 'BS-0401',
  title: 'Blue umbrella',
  category: 'Umbrella',
  status: 'released',
  holding_office_name: OFFICE.name,
  received_by_name: 'Rosa Reyes',
  finder_payout_name: null,
  finder_payout_id_type: null,
  finder_payout_id_last4: null,
  finder_payout_receipt_no: null,
  finder_payout_amount: null,
  finder_payout_office_name: null,
  finder_payout_at: null,
  claimant_name: 'Maria Santos',
  claimant_id_last4: '4921',
  releasing_office_name: OFFICE.name,
  // 13:38 on 4 Dec 2026 in Manila.
  released_at: '2026-12-04T05:38:00Z',
  released_by_name: 'Juan Dela Cruz',
  pending_payout_cancelled_at: null,
  pending_payout_cancelled_office_name: null,
  pending_payout_cancel_reason: null,
  one_tenth_reward_amount: null,
  one_tenth_reward_receipt_no: null,
};

function json(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

/** A held, non-cash item; the custody RPC answers with `respondRecord`. */
async function openHeldItem(page, respondRecord) {
  const releaseCalls = [];
  const recordCalls = [];
  await page.route('**/rest/v1/rpc/get_item_public', (route) =>
    json(route, [
      {
        id: ITEM_ID,
        ref_code: 'BS-0401',
        title: 'Blue umbrella',
        category: 'Umbrella',
        status: 'held',
        image_url: null,
        holding_office_id: OFFICE.id,
        holding_office_name: OFFICE.name,
        counter_hours: OFFICE.counter_hours,
        office_address: OFFICE.address,
        created_at: '2026-12-01T01:00:00Z',
      },
    ]),
  );
  await page.route('**/rest/v1/items?**', (route) =>
    json(route, {
      is_cash: false,
      cash_amount: null,
      reward_date: null,
      finder_name: null,
    }),
  );
  await page.route('**/rest/v1/rpc/release_item_at_counter', (route) => {
    releaseCalls.push(route.request().postDataJSON());
    return route.fulfill({ contentType: 'application/json', body: 'null' });
  });
  await page.route('**/rest/v1/rpc/get_item_custody_record', (route) => {
    recordCalls.push(route.request().postDataJSON());
    return respondRecord(route);
  });

  await openRoute(page, `/items/${ITEM_ID}`);
  return { releaseCalls, recordCalls };
}

async function confirmRelease(page) {
  const release = page.getByRole('form', { name: 'Release item to claimant' });
  await release.getByLabel('Claimant name').fill('Maria Santos');
  await release.getByLabel('ID reference').fill('UBID-4921');
  await release.getByLabel('Released by').fill('Juan Dela Cruz');
  await release.getByRole('button', { name: 'Confirm release' }).click();
}

test.describe('release record right after release (#229)', () => {
  test.use({ signedInAs: 'office' });

  test('shows who and when without a reload', async ({ page, pageErrors }) => {
    const { releaseCalls, recordCalls } = await openHeldItem(page, (route) =>
      json(route, [RELEASED]),
    );
    // Nothing is asked of the custody RPC while the item is still held.
    expect(recordCalls).toHaveLength(0);

    await confirmRelease(page);

    await expect.poll(() => releaseCalls.length).toBe(1);
    expect(releaseCalls[0]).toMatchObject({
      p_released_by_name: 'Juan Dela Cruz',
    });
    const record = page.getByRole('region', { name: 'Released to owner' });
    await expect(record).toBeVisible();
    await expect(record).toContainText('Maria Santos');
    await expect(record).toContainText('••••4921');
    await expect(record).toContainText(OFFICE.name);
    await expect(record).toContainText('Juan Dela Cruz');
    await expect(record).toContainText('4 Dec 2026, 13:38');
    expect(recordCalls).toEqual([{ p_item_id: ITEM_ID }]);

    // The release form is gone, and focus stays on the confirmation.
    await expect(
      page.getByRole('form', { name: 'Release item to claimant' }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('status').filter({ hasText: 'Released to Maria Santos.' }),
    ).toBeFocused();
    expect(pageErrors).toEqual([]);
  });

  test('offers a retry when the record cannot load', async ({ page }) => {
    let fail = true;
    let releaseRetry;
    const retryHeld = new Promise((resolve) => {
      releaseRetry = resolve;
    });
    const { recordCalls } = await openHeldItem(page, async (route) => {
      if (fail) {
        return json(route, { code: 'XX000', message: 'database unavailable' }, 500);
      }
      await retryHeld;
      return json(route, [RELEASED]);
    });

    await confirmRelease(page);

    await expect(
      page.getByText('The release was saved, but its record could not load.'),
    ).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Released to owner' }),
    ).toHaveCount(0);
    // The release is not offered again.
    await expect(
      page.getByRole('form', { name: 'Release item to claimant' }),
    ).toHaveCount(0);

    fail = false;
    const retry = page.getByRole('button', { name: 'Show release record' });
    await retry.focus();
    await page.keyboard.press('Enter');

    // While the retry is in flight the button stays, marked busy, and keeps
    // keyboard focus instead of dropping it to the page body.
    const busy = page.getByRole('button', { name: 'Loading release record…' });
    await expect(busy).toBeFocused();
    await expect(busy).toHaveAttribute('aria-disabled', 'true');
    releaseRetry();

    const record = page.getByRole('region', { name: 'Released to owner' });
    await expect(record).toContainText('4 Dec 2026, 13:38');
    await expect(
      page.getByRole('button', { name: /release record/ }),
    ).toHaveCount(0);
    // Once the record shows, focus lands on the release confirmation.
    await expect(
      page.getByRole('status').filter({ hasText: 'Released to Maria Santos.' }),
    ).toBeFocused();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
    expect(recordCalls).toHaveLength(2);
  });

  for (const theme of ['light', 'dark']) {
    test(`has no axe violations after release in ${theme} theme`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await openHeldItem(page, (route) => json(route, [RELEASED]));
      await confirmRelease(page);
      await expect(
        page.getByRole('region', { name: 'Released to owner' }),
      ).toBeVisible();

      const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      expect(
        results.violations.map(
          (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
        ),
      ).toEqual([]);
    });
  }
});
