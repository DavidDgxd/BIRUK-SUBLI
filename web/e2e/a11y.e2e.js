import AxeBuilder from '@axe-core/playwright';
import { test, expect, ROUTES, openRoute, acceptIntakeTerms } from './fixtures.js';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

async function expectNoA11yViolations(page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const summary = results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
  expect(summary).toEqual([]);
}

for (const { path, role } of ROUTES) {
  test.describe(`a11y ${path}`, () => {
    test.use({ signedInAs: role });

    for (const theme of ['light', 'dark']) {
      test(`${theme} theme`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: theme });
        await openRoute(page, path);

        if (role) {
          // The gate let the session through, so the real page is audited.
          await expect(
            page.getByRole('link', { name: 'Go to staff log in' }),
          ).toHaveCount(0);
        }

        await expectNoA11yViolations(page);

        // One h1, and no heading level skipped on the way down.
        const levels = await page
          .locator('h1, h2, h3, h4, h5, h6')
          .evaluateAll((nodes) =>
            nodes
              .filter((node) => node.checkVisibility())
              .map((node) => Number(node.tagName[1])),
          );
        expect(levels.filter((level) => level === 1)).toHaveLength(1);
        levels.forEach((level, index) => {
          if (index > 0)
            expect(level).toBeLessThanOrEqual(levels[index - 1] + 1);
        });

        // Every form control a user can reach is named by a visible <label for>
        // pointing at its id. Controls in a closed dialog, or hidden from
        // assistive tech behind a labelled button, are not reachable.
        const unlabelled = await page
          .locator(
            'input:not([type=hidden]):not([type=submit]), select, textarea',
          )
          .evaluateAll((controls) =>
            controls
              .filter((control) => control.checkVisibility())
              .filter(
                (control) => control.getAttribute('aria-hidden') !== 'true',
              )
              .filter((control) => {
                const label =
                  control.id &&
                  document.querySelector(
                    `label[for="${CSS.escape(control.id)}"]`,
                  );
                return !label || !label.checkVisibility();
              })
              .map((control) => control.outerHTML.slice(0, 80)),
          );
        expect(unlabelled).toEqual([]);
      });
    }
  });
}

test.describe('a11y /staff/items open lost-report queue', () => {
  test.use({ signedInAs: 'office' });

  for (const theme of ['light', 'dark']) {
    test(`${theme} theme`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.route('**/rest/v1/rpc/staff_list_open_lost_reports', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            {
              id: 'aaaaaaaa-2222-4222-8222-aaaaaaaaaaa1',
              ref_code: 'LR-0301',
              description: 'Black folding umbrella with a wooden handle',
              image_url: `data:image/png;base64,${PNG_1PX.toString('base64')}`,
              area_route: 'Session Road',
              date_lost: '2026-11-28',
              created_at: '2026-11-28T09:00:00Z',
            },
            {
              id: 'aaaaaaaa-2222-4222-8222-aaaaaaaaaaa2',
              ref_code: 'LR-0302',
              description: 'Blue backpack with a white logo',
              image_url: null,
              area_route: 'Rizal Park',
              date_lost: '2026-11-29',
              created_at: '2026-11-29T09:00:00Z',
            },
          ]),
        }),
      );

      await openRoute(page, '/staff/items');
      await expect(
        page.getByRole('heading', { name: 'Open lost reports' }),
      ).toBeVisible();

      // US-44: the close form only exists after the officer opens a row, so the
      // audit runs with the reason picker and note field on screen.
      await page.getByRole('button', { name: 'Close report LR-0301' }).click();
      await page.getByRole('radio', { name: 'Other' }).check();
      await expect(page.getByLabel('Note')).toBeVisible();

      await expectNoA11yViolations(page);

      const levels = await page
        .locator('h1, h2, h3, h4, h5, h6')
        .evaluateAll((nodes) =>
          nodes
            .filter((node) => node.checkVisibility())
            .map((node) => Number(node.tagName[1])),
        );
      expect(levels.filter((level) => level === 1)).toHaveLength(1);
      levels.forEach((level, index) => {
        if (index > 0) expect(level).toBeLessThanOrEqual(levels[index - 1] + 1);
      });
    });
  }
});

test('browse masks Documents / IDs titles and photos', async ({ page }) => {
  await openRoute(page, '/browse');
  await expect(
    page.getByRole('heading', { name: 'Documents / IDs' }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Juan Dela Cruz ID' }),
  ).toHaveCount(0);
  await expect(
    page.locator('img[alt="Photo of Juan Dela Cruz ID"]'),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Next' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
});

test.describe('a11y /staff/intake receipt with lost-report flags', () => {
  test.use({ signedInAs: 'office' });

  for (const theme of ['light', 'dark']) {
    test(`${theme} theme`, async ({ page }) => {
      // US-16 [REQ-008 -> FR-002, NFR-002, UR-003]: the flags panel only
      // exists on a completed receipt, so the audit runs after a real intake.
      await page.emulateMedia({ colorScheme: theme });
      await page.route('**/caption/image', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ caption: 'A black folding umbrella.' }),
        }),
      );
      await page.route('**/rest/v1/rpc/submit_staff_custody', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            { ref_code: 'BS-0311', item_id: 'e2e-item-a11y' },
          ]),
        }),
      );
      await page.route('**/rest/v1/rpc/match_lost_reports', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            {
              lost_report_id: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1',
              ref_code: 'LR-0301',
              description: 'Black folding umbrella with a wooden handle',
              image_url: null,
              area_route: 'Session Road',
              date_lost: '2026-09-28',
              contact_info: '0918 111 1111',
              similarity: 0.82,
            },
          ]),
        }),
      );

      await openRoute(page, '/staff/intake');
      await page.locator('form input[type=file]').setInputFiles({
        name: 'umbrella.png',
        mimeType: 'image/png',
        buffer: PNG_1PX,
      });
      await page.getByLabel('Item Name').fill('Black folding umbrella');
      await page.getByLabel('Category').selectOption('Umbrellas & Rain Gear');
      await page.getByLabel('Storage location').fill('Locker 3, Bin A');
      await page.getByLabel('Received by').fill('Rosa Reyes');
      // #212: the photo caption fills Item Name only, so the notes are typed.
      await page
        .getByLabel('Private verification notes')
        .fill('Wooden handle, small tear near the canopy.');
      await acceptIntakeTerms(page);
      await page.getByRole('button', { name: 'Take into custody' }).click();
      await expect(
        page.getByRole('heading', { name: 'Possible lost-item matches' }),
      ).toBeVisible();

      await expectNoA11yViolations(page);

      // One h1, and no heading level skipped on the way down (the receipt's
      // h2, the panel's h3, and the announcement draft's h3 all sit under it).
      const levels = await page
        .locator('h1, h2, h3, h4, h5, h6')
        .evaluateAll((nodes) =>
          nodes
            .filter((node) => node.checkVisibility())
            .map((node) => Number(node.tagName[1])),
        );
      expect(levels.filter((level) => level === 1)).toHaveLength(1);
      levels.forEach((level, index) => {
        if (index > 0) expect(level).toBeLessThanOrEqual(levels[index - 1] + 1);
      });
    });
  }
});

test.describe('a11y /staff/intake receipt for a campus ID', () => {
  test.use({ signedInAs: 'office' });

  for (const theme of ['light', 'dark']) {
    test(`${theme} theme`, async ({ page }) => {
      // #106: this receipt's announcement draft has no photo or photo button.
      await page.emulateMedia({ colorScheme: theme });
      await page.route('**/caption/image', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ caption: 'A UB ID card.' }),
        }),
      );
      await page.route('**/rest/v1/rpc/submit_staff_custody', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            { ref_code: 'BS-0312', item_id: 'e2e-item-a11y-document' },
          ]),
        }),
      );

      await openRoute(page, '/staff/intake');
      await page.locator('form input[type=file]').setInputFiles({
        name: 'id.png',
        mimeType: 'image/png',
        buffer: PNG_1PX,
      });
      await page.getByLabel('Item Name').fill('Juan Dela Cruz UB ID');
      await page.getByLabel('Category').selectOption('Campus IDs & Documents');
      await page.getByLabel('Storage location').fill('Locker 3, Bin C');
      await page.getByLabel('Received by').fill('Rosa Reyes');
      // #212: the photo caption fills Item Name only, so the notes are typed.
      await page
        .getByLabel('Private verification notes')
        .fill('Student ID, name and number visible.');
      await acceptIntakeTerms(page);
      await page.getByRole('button', { name: 'Take into custody' }).click();
      await expect(page.getByLabel('English announcement')).toHaveValue(
        /Found a document or ID at/,
      );

      await expectNoA11yViolations(page);
    });
  }
});

test.describe('a11y /staff/login errors', () => {
  for (const theme of ['light', 'dark']) {
    test(`${theme} theme`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await openRoute(page, '/staff/login');

      await page.getByRole('button', { name: 'Sign in', exact: true }).click();

      const emailField = page.locator('.field').filter({
        has: page.getByLabel('Email', { exact: true }),
      });
      const passwordField = page.locator('.field').filter({
        has: page.getByLabel('Password', { exact: true }),
      });
      await expect(emailField.locator('.form-error')).toHaveText(
        'Enter the office email.',
      );
      await expect(passwordField.locator('.form-error')).toHaveText(
        'Enter the office password.',
      );

      await expectNoA11yViolations(page);
    });
  }
});

/*
 * US-42: the route loop above audits /staff/items with the default empty
 * fixture, so the search box, a filtered results region and the found
 * lost-report panel are never exercised. These tests mock a populated list and
 * a found report and audit each state at every configured viewport.
 */
const SEARCH_ITEMS = [
  {
    id: 'a11y-item-1',
    ref_code: 'BS-0701',
    title: 'Blue umbrella',
    category: 'Umbrella',
    date_received: '2026-11-01',
    storage_location: 'Locker 2, Bin B',
    description: 'serial 12345',
  },
];

const SEARCH_LOST_REPORT = {
  ref_code: 'LR-0100',
  description: 'Blue backpack with a logo',
  area_route: 'Session Road',
  date_lost: '2026-11-10',
  status: 'open',
};

async function mockDashboardSearch(page) {
  await page.route('**/rest/v1/items?**', (route) => {
    const select =
      new URL(route.request().url()).searchParams.get('select') ?? '';
    if (select.includes('ref_code')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SEARCH_ITEMS),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        is_cash: false,
        cash_amount: null,
        reward_date: null,
        finder_name: null,
      }),
    });
  });

  await page.route('**/rest/v1/rpc/staff_lookup_lost_report', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([SEARCH_LOST_REPORT]),
    }),
  );
}

async function expectSensibleHeadingOrder(page) {
  const levels = await page
    .locator('h1, h2, h3, h4, h5, h6')
    .evaluateAll((nodes) =>
      nodes
        .filter((node) => node.checkVisibility())
        .map((node) => Number(node.tagName[1])),
    );
  expect(levels.filter((level) => level === 1)).toHaveLength(1);
  levels.forEach((level, index) => {
    if (index > 0) expect(level).toBeLessThanOrEqual(levels[index - 1] + 1);
  });
}

test.describe('a11y /staff/items dashboard search', () => {
  test.use({ signedInAs: 'office' });

  for (const theme of ['light', 'dark']) {
    test(`${theme} theme: filtered held items`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await mockDashboardSearch(page);
      await openRoute(page, '/staff/items');

      const search = page.getByRole('searchbox', {
        name: 'Search held items and lost-report codes',
      });
      await search.fill('umbrella');

      const results = page.getByRole('region', {
        name: 'Held items matching umbrella',
      });
      await expect(results).toBeVisible();
      await expect(results).toContainText('Blue umbrella');
      await expect(results).toContainText('Locker 2, Bin B');
      await expect(results).toContainText('serial 12345');

      await expectNoA11yViolations(page);
      await expectSensibleHeadingOrder(page);
    });

    test(`${theme} theme: found lost report`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await mockDashboardSearch(page);
      await openRoute(page, '/staff/items');

      const search = page.getByRole('searchbox', {
        name: 'Search held items and lost-report codes',
      });
      await search.fill('LR-0100');

      const panel = page.locator('.staff-lost');
      await expect(
        panel.getByRole('heading', { name: 'Lost report' }),
      ).toBeVisible();
      await expect(panel).toContainText('LR-0100');
      await expect(panel).toContainText('Blue backpack with a logo');
      await expect(panel).toContainText('Session Road');

      await expectNoA11yViolations(page);
      await expectSensibleHeadingOrder(page);
    });

    // #239: the received-date range applied, then an impossible range.
    test(`${theme} theme: received-date filter`, async ({ page }) => {
      await page.clock.setFixedTime(new Date('2026-11-04T04:00:00Z'));
      await page.emulateMedia({ colorScheme: theme });
      await mockDashboardSearch(page);
      await openRoute(page, '/staff/items');

      await page.getByLabel('Received from').fill('2026-11-01');
      await page.getByLabel('Received to').fill('2026-11-02');
      await expect(
        page.getByRole('region', {
          name: 'Held items received from 1 Nov 2026 to 2 Nov 2026',
        }),
      ).toContainText('Blue umbrella');

      await expectNoA11yViolations(page);
      await expectSensibleHeadingOrder(page);
    });

    test(`${theme} theme: received-date error`, async ({ page }) => {
      await page.clock.setFixedTime(new Date('2026-11-04T04:00:00Z'));
      await page.emulateMedia({ colorScheme: theme });
      await mockDashboardSearch(page);
      await openRoute(page, '/staff/items');

      await page.getByLabel('Received from').fill('2026-11-03');
      await page.getByLabel('Received to').fill('2026-11-01');
      await expect(page.locator('.staff-search .form-error')).toBeVisible();
      await expect(page.getByLabel('Received to')).toHaveAttribute(
        'aria-invalid',
        'true',
      );

      await expectNoA11yViolations(page);
      await expectSensibleHeadingOrder(page);
    });
  }
});
