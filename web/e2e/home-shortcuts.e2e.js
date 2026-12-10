import AxeBuilder from '@axe-core/playwright';
import { test, expect, openRoute } from './fixtures.js';

/*
 * #238: the "Lost or found something?" tiles follow the staff session, so an
 * officer records items through intake instead of filing a public found report.
 */

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const ROLES = [
  {
    role: null,
    label: 'signed out',
    tiles: [
      ['Report a lost item', '/report/lost'],
      ['Report a found item', '/report/found'],
    ],
  },
  {
    role: 'office',
    label: 'office staff',
    tiles: [
      ['Record an item', '/staff/intake'],
      ['Held items', '/staff/items'],
    ],
  },
  {
    role: 'admin',
    label: 'central admin',
    tiles: [
      ['Offices', '/admin/offices'],
      ['Usage report', '/admin/usage-report'],
    ],
  },
];

const ALL_TITLES = ROLES.flatMap(({ tiles }) => tiles.map(([title]) => title));

function shortcutSection(page) {
  return page.getByRole('region', { name: 'Lost or found something?' });
}

for (const { role, label, tiles } of ROLES) {
  test.describe(`home shortcuts, ${label}`, () => {
    test.use({ signedInAs: role });

    test('shows the tiles for this session and none of the others', async ({
      page,
    }) => {
      await openRoute(page, '/');
      const section = shortcutSection(page);

      await expect(
        section.getByRole('heading', { level: 2, name: 'Lost or found something?' }),
      ).toBeVisible();
      await expect(section.getByRole('link')).toHaveCount(tiles.length);
      for (const [title, href] of tiles) {
        await expect(
          section.getByRole('link', { name: new RegExp(`^${title}`) }),
        ).toHaveAttribute('href', href);
      }

      const own = tiles.map(([title]) => title);
      for (const title of ALL_TITLES.filter((t) => !own.includes(t))) {
        await expect(
          section.getByRole('link', { name: new RegExp(`^${title}`) }),
        ).toHaveCount(0);
      }
    });

    if (role) {
      for (const theme of ['light', 'dark']) {
        test(`passes axe in the ${theme} theme`, async ({ page }) => {
          await page.emulateMedia({ colorScheme: theme });
          await openRoute(page, '/');
          await expect(
            shortcutSection(page).getByRole('link', {
              name: new RegExp(`^${tiles[0][0]}`),
            }),
          ).toBeVisible();

          const results = await new AxeBuilder({ page })
            .withTags(WCAG_TAGS)
            .analyze();
          const summary = results.violations.map(
            (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
          );
          expect(summary).toEqual([]);
        });
      }
    }
  });
}

for (const { role, label } of ROLES.filter(({ role }) => role)) {
  test.describe(`empty search results, ${label}`, () => {
    test.use({ signedInAs: role });

    test('does not offer the public lost report', async ({ page }) => {
      await page.route('**/rest/v1/rpc/match_items_two_tower', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '[]',
        }),
      );

      await openRoute(page, '/search?q=umbrella');

      await expect(
        page.getByRole('heading', { name: 'No close match' }),
      ).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Search again' }),
      ).toBeVisible();
      await expect(
        page.getByRole('link', { name: 'Report it lost' }),
      ).toHaveCount(0);
    });
  });
}
