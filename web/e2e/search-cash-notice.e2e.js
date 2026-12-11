import AxeBuilder from '@axe-core/playwright';
import { test, expect, openRoute } from './fixtures.js';

// Issue #237: found cash is never a public result. A search about money shows
// one "ask at the counter" card instead, whether or not any cash is held.

const EMBEDDING = Array.from({ length: 384 }, (_, index) => (index === 0 ? 1 : 0));

function row(id, title, category, score = 0.9) {
  return {
    id,
    ref_code: id.slice(0, 8).toUpperCase(),
    title,
    category,
    status: 'held',
    image_url: null,
    holding_office_id: 'UB_SECURITY',
    holding_office_name: 'University of Baguio Security Office',
    counter_hours: 'Mon–Fri, 8:00–17:00',
    office_address: 'University of Baguio, Gen. Luna Road, Baguio',
    created_at: '2026-09-10T00:00:00Z',
    date_received: '2026-09-10',
    similarity: score,
    text_similarity: score,
    image_similarity: null,
    lexical_score: 1,
    score,
  };
}

const CASH_ROW = row('11111111-1111-1111-1111-111111111111', 'Cash', 'Cash', 0.95);
const UMBRELLA_ROW = row('22222222-2222-2222-2222-222222222222', 'Blue umbrella', 'Umbrellas & Rain Gear');

async function mockSearch(page, rows) {
  await page.route('**/embed/query', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ vector: EMBEDDING }),
    }),
  );
  await page.route('**/rest/v1/rpc/match_items_two_tower', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) }),
  );
}

const cashCard = (page) => page.getByRole('region', { name: 'Lost money?' });

test('a cash search shows the counter card and no cash rows, even from a stale RPC', async ({ page }) => {
  await mockSearch(page, [CASH_ROW]);
  await openRoute(page, '/search?q=nawala%20ang%20pera');

  await expect(cashCard(page)).toBeVisible();
  await expect(cashCard(page)).toContainText("doesn't show amounts or other details of found cash");
  await expect(cashCard(page).getByRole('link', { name: 'Find a counter' })).toHaveAttribute('href', '/offices');
  await expect(page.getByRole('status').filter({ hasText: 'No close match found.' })).toHaveCount(1);
  await expect(page.locator('.results__list')).toHaveCount(0);
});

test('the card looks the same when no cash is held at all', async ({ page }) => {
  await mockSearch(page, []);
  await openRoute(page, '/search?q=cash');
  await expect(cashCard(page)).toBeVisible();
});

test('a cash search still lists matching non-cash items', async ({ page }) => {
  await mockSearch(page, [CASH_ROW, UMBRELLA_ROW]);
  await openRoute(page, '/search?q=money%20umbrella');

  await expect(cashCard(page)).toBeVisible();
  await expect(page.getByText('Blue umbrella')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Best matches' })).toBeVisible();
  await expect(page.locator('.results__count')).toHaveText('1 match, best first');
});

test('other searches do not show the card', async ({ page }) => {
  await mockSearch(page, [UMBRELLA_ROW]);
  await openRoute(page, '/search?q=cashmere%20umbrella');
  await expect(page.getByText('Blue umbrella')).toBeVisible();
  await expect(cashCard(page)).toHaveCount(0);
});

test('browse leaves out cash a stale RPC still returns', async ({ page }) => {
  await page.route('**/rest/v1/rpc/list_public_items', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([CASH_ROW, UMBRELLA_ROW]),
    }),
  );
  await openRoute(page, '/browse');

  await expect(page.getByText("Found cash isn't listed; ask at a counter.")).toBeVisible();
  await expect(page.getByText('Blue umbrella')).toBeVisible();
  await expect(page.locator('.results__list li')).toHaveCount(1);
});

for (const theme of ['light', 'dark']) {
  test(`the cash card passes WCAG 2.2 AA in the ${theme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await mockSearch(page, []);
    await openRoute(page, '/search?q=pera');
    await expect(cashCard(page)).toBeVisible();

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations.map((v) => v.id)).toEqual([]);
  });
}
