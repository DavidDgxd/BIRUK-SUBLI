import AxeBuilder from '@axe-core/playwright';
import { test, expect, openRoute, OFFICE } from './fixtures.js';

/*
 * [FR-011] get_item_public returns a cash row only to the holding office or the
 * central admin. Everyone else gets the empty result a released item gives, so
 * /items/:id shows its ordinary not-found state for a held cash id.
 */

const CASH_ID = '99999999-9999-4999-8999-999999999999';
const UNKNOWN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const NOT_FOUND_COPY =
  'We could not find that item. It may already have been released, or the link may be mistyped.';

const CASH_ROW = {
  id: CASH_ID,
  ref_code: 'BS-0901',
  title: 'Cash',
  category: 'Cash',
  status: 'held',
  image_url: null,
  holding_office_id: OFFICE.id,
  holding_office_name: OFFICE.name,
  counter_hours: OFFICE.counter_hours,
  office_address: OFFICE.address,
  created_at: '2026-05-20T01:00:00Z',
};

function json(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

function notFoundText(page) {
  return page
    .getByRole('status')
    .filter({ hasText: 'Item not found' })
    .locator('.state__text');
}

/**
 * The masked public row, plus the staff-only items read the release and payout
 * panels need for the amount and the reward date.
 */
async function mockCashItem(page) {
  await page.route('**/rest/v1/rpc/get_item_public**', (route) =>
    json(route, [CASH_ROW]),
  );
  await page.route('**/rest/v1/items?**', (route) => {
    const select =
      new URL(route.request().url()).searchParams.get('select') ?? '';
    if (select === 'description') return json(route, { description: null });
    return json(route, {
      is_cash: true,
      cash_amount: 1500,
      reward_date: '2026-05-20',
      finder_name: 'Ana Reyes',
    });
  });
}

test.describe('anonymous visitor on a held cash item', () => {
  test('shows the same not-found page as an unknown id', async ({ page }) => {
    await page.route('**/rest/v1/rpc/get_item_public**', (route) =>
      json(route, []),
    );

    await openRoute(page, `/items/${CASH_ID}`);
    await expect(
      page.getByRole('heading', { name: 'Item not found' }),
    ).toBeVisible();
    await expect(notFoundText(page)).toHaveText(NOT_FOUND_COPY);
    const cashCopy = await notFoundText(page).innerText();

    await openRoute(page, `/items/${UNKNOWN_ID}`);
    await expect(
      page.getByRole('heading', { name: 'Item not found' }),
    ).toBeVisible();
    await expect(notFoundText(page)).toHaveText(cashCopy);
  });

  for (const theme of ['light', 'dark']) {
    test(`the not-found page has no axe violations in ${theme} theme`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.route('**/rest/v1/rpc/get_item_public**', (route) =>
        json(route, []),
      );
      await openRoute(page, `/items/${CASH_ID}`);
      await expect(
        page.getByRole('heading', { name: 'Item not found' }),
      ).toBeVisible();

      const results = await new AxeBuilder({ page })
        .withTags(WCAG_TAGS)
        .analyze();
      expect(
        results.violations.map(
          (v) =>
            `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
        ),
      ).toEqual([]);
    });
  }
});

test.describe('holding-office staff on a held cash item', () => {
  test.use({ signedInAs: 'office' });

  test('renders the masked Cash page and its release and payout controls', async ({
    page,
    pageErrors,
  }) => {
    await mockCashItem(page);
    await openRoute(page, `/items/${CASH_ID}`);

    const heading = page.getByRole('heading', { level: 1, name: 'Cash' });
    await expect(heading).toBeVisible();
    await expect(heading).toBeFocused();
    await expect(page.locator('.item-meta')).toContainText(
      'Cash. Reference BS-0901.',
    );
    await expect(
      page.getByRole('img', { name: 'No photo available' }),
    ).toBeVisible();

    const release = page.getByRole('form', {
      name: 'Release item to claimant',
    });
    await expect(release).toBeVisible();
    await expect(release.getByLabel('Claimant name')).toBeVisible();

    const payout = page.getByRole('form', {
      name: 'Release cash reward to finder',
    });
    await expect(payout).toBeVisible();
    await expect(
      page.getByRole('heading', {
        name: 'Release Cash Reward to Finder (Art. 719)',
      }),
    ).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  for (const theme of ['light', 'dark']) {
    test(`the staff controls have no axe violations in ${theme} theme`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await mockCashItem(page);
      await openRoute(page, `/items/${CASH_ID}`);
      await expect(
        page.getByRole('form', { name: 'Release cash reward to finder' }),
      ).toBeVisible();

      const results = await new AxeBuilder({ page })
        .withTags(WCAG_TAGS)
        .include('.staff-tools')
        .analyze();
      expect(
        results.violations.map(
          (v) =>
            `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
        ),
      ).toEqual([]);
    });
  }
});
