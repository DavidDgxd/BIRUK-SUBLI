import { test, expect, openRoute, acceptIntakeTerms } from './fixtures.js';

const REPORT = {
  id: '11111111-1111-1111-1111-111111111111',
  ref_code: 'FR-0101',
  short_note: 'Black folding umbrella with a wooden handle',
  found_location: 'Malcolm Square, near the stage',
  found_date: '2026-09-30',
  finder_contact: '0917 000 0000',
  image_url: 'https://example.test/found-report.webp',
  created_at: '2026-09-30T08:00:00Z',
};

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

// Distinct vectors: p_embedding can only be their average if the reused photo
// was embedded.
const TEXT_VECTOR = Array.from({ length: 512 }, (_, index) =>
  index === 0 ? 1 : 0,
);
const IMAGE_VECTOR = Array.from({ length: 512 }, (_, index) =>
  index === 1 ? 1 : 0,
);

test.describe('staff intake prefill (US-10)', () => {
  test.use({ signedInAs: 'office' });

  test('selecting a pending self-report copies its photo and note, then converts it', async ({
    page,
  }) => {
    let converted = false;
    let imageEmbeds = 0;
    const submissions = [];

    await page.route('https://example.test/found-report.webp', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: PNG_1PX,
      }),
    );

    await page.route('**/rest/v1/found_reports**', (route) => {
      if (route.request().method() !== 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '[]',
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(converted ? [] : [REPORT]),
      });
    });

    await page.route('**/rest/v1/rpc/submit_staff_custody', (route) => {
      submissions.push(route.request().postDataJSON());
      converted = true;
      // US-16: table (ref_code, item_id) arrives as a one-row array.
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { ref_code: 'BS-0115', item_id: 'e2e-item-prefill' },
        ]),
      });
    });

    await page.route('**/embed/text', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ vector: TEXT_VECTOR }),
      }),
    );

    await page.route('**/embed/image', (route) => {
      imageEmbeds += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ vector: IMAGE_VECTOR }),
      });
    });

    await openRoute(page, '/staff/intake');

    await expect(
      page.getByRole('heading', { name: 'Pending self-reports' }),
    ).toBeVisible();
    await expect(page.getByText('FR-0101')).toBeVisible();

    await page
      .getByRole('button', { name: /FR-0101/ })
      .click();

    await expect(
      page.getByText('Pre-filled from self-report FR-0101'),
    ).toBeVisible();
    await expect(page.getByLabel('Item Name')).toHaveValue(REPORT.short_note);
    await expect(page.getByLabel('Private verification notes')).toHaveValue(
      REPORT.short_note,
    );
    await expect(page.locator('.photo-chip__img')).toHaveAttribute(
      'src',
      REPORT.image_url,
    );

    await page.getByLabel('Category').selectOption('Bags & Luggage');
    await page.getByLabel('Storage location').fill('Locker 2, Bin B');
    await page.getByLabel('Received by').fill('Rosa Reyes');
    await acceptIntakeTerms(page);
    await page.getByRole('button', { name: 'Take into custody' }).click();

    await expect(page.getByText('BS-0115')).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(imageEmbeds).toBe(1);
    expect(submissions[0]).toMatchObject({
      p_found_report_id: REPORT.id,
      p_image_url: REPORT.image_url,
      p_title: REPORT.short_note,
    });

    // Normalized average of text and photo, not the text vector alone.
    const submittedEmbedding = submissions[0].p_embedding;
    expect(submittedEmbedding).toHaveLength(512);
    expect(submittedEmbedding[0]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(submittedEmbedding[1]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(
      submittedEmbedding.slice(2).every((value) => Math.abs(value) < 1e-12),
    ).toBe(true);

    await expect(
      page.getByText('No pending self-reports yet. Record the item in the form below.'),
    ).toBeVisible();
  });

  test('converts a report with a legacy badly formatted contact as non-cash (#253 review)', async ({
    page,
  }) => {
    const submissions = [];
    const legacyReport = { ...REPORT, finder_contact: '67' };

    await page.route('https://example.test/found-report.webp', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: PNG_1PX,
      }),
    );
    await page.route('**/rest/v1/found_reports**', (route) => {
      if (route.request().method() !== 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '[]',
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(submissions.length ? [] : [legacyReport]),
      });
    });
    await page.route('**/rest/v1/rpc/submit_staff_custody', (route) => {
      submissions.push(route.request().postDataJSON());
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { ref_code: 'BS-0116', item_id: 'e2e-item-legacy-contact' },
        ]),
      });
    });
    await page.route('**/embed/text', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ vector: TEXT_VECTOR }),
      }),
    );
    await page.route('**/embed/image', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ vector: IMAGE_VECTOR }),
      }),
    );

    await openRoute(page, '/staff/intake');
    await page.getByRole('button', { name: /FR-0101/ }).click();
    await expect(
      page.getByText('Pre-filled from self-report FR-0101'),
    ).toBeVisible();

    // Non-cash: the finder contact field is not shown, so the legacy bad
    // contact must not block (or be sent with) this intake.
    await page.getByLabel('Category').selectOption('Bags & Luggage');
    await page.getByLabel('Storage location').fill('Locker 2, Bin B');
    await page.getByLabel('Received by').fill('Rosa Reyes');
    await acceptIntakeTerms(page);
    await page.getByRole('button', { name: 'Take into custody' }).click();

    await expect(page.getByText('BS-0116')).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({
      p_found_report_id: REPORT.id,
      p_category: 'Bags & Luggage',
      p_finder_contact: null,
    });
  });

  test('keeps fields already entered when a report is selected', async ({
    page,
  }) => {
    await page.route('**/rest/v1/found_reports**', (route) => {
      if (route.request().method() !== 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '[]',
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ ...REPORT, image_url: null }]),
      });
    });

    await openRoute(page, '/staff/intake');

    await page.getByLabel('Category').selectOption('Electronics & Gadgets');
    await page.getByLabel('Storage location').fill('Locker 9');
    await page.getByLabel('Received by').fill('Rosa Reyes');
    await page.getByLabel('Date received').fill('2026-09-29');

    await page.getByRole('button', { name: /FR-0101/ }).click();

    await expect(page.getByLabel('Item Name')).toHaveValue(REPORT.short_note);
    await expect(page.getByLabel('Category')).toHaveValue('Electronics & Gadgets');
    await expect(page.getByLabel('Storage location')).toHaveValue('Locker 9');
    await expect(page.getByLabel('Date received')).toHaveValue('2026-09-29');

    await page.getByLabel('Storage location').fill('Locker 10');
    await page.getByLabel('Received by').fill('Rosa Reyes');
    await page.getByRole('button', { name: /FR-0101/ }).click();

    await expect(page.getByLabel('Storage location')).toHaveValue('Locker 10');
  });

  test('loads pending self-reports a page at a time', async ({
    page,
  }, testInfo) => {
    const reports = Array.from({ length: 25 }, (_, index) => ({
      id: `report-${index + 1}`,
      ref_code: `FR-${String(index + 1).padStart(4, '0')}`,
      short_note: `Pending report ${index + 1}`,
      found_location: 'University of Baguio Main Lobby',
      found_date: '2026-09-30',
      finder_contact: '0917 000 0000',
      image_url: null,
      created_at: '2026-09-30T08:00:00Z',
    }));

    await page.route('**/rest/v1/found_reports**', (route) => {
      const url = new URL(route.request().url());
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 20);
      const pageReports = reports.slice(offset, offset + limit);
      const end = pageReports.length ? offset + pageReports.length - 1 : 0;

      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: {
          'access-control-allow-origin': '*',
          'access-control-expose-headers': 'content-range',
          'content-range': `${offset}-${end}/${reports.length}`,
        },
        body: JSON.stringify(pageReports),
      });
    });

    await openRoute(page, '/staff/intake');

    await expect(page.getByText('25 waiting')).toBeVisible();
    await expect(page.locator('.pending-report')).toHaveCount(20);
    await expect(page.getByText('FR-0021')).toHaveCount(0);

    await page.getByRole('button', { name: 'Show 5 more' }).click();

    await expect(page.locator('.pending-report')).toHaveCount(25);
    await expect(page.getByText('FR-0025')).toBeVisible();
    await expect(
      page.getByRole('button', { name: /Show .* more/ }),
    ).toHaveCount(0);

    if (testInfo.project.name === 'w1280') {
      const queue = page.locator('.pending-reports');
      const overflowY = await queue.evaluate(
        (node) => getComputedStyle(node).overflowY,
      );
      expect(overflowY).toBe('visible');

      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator('.pending-report').first().hover();
      await page.mouse.wheel(0, 600);

      await expect
        .poll(() => page.evaluate(() => window.scrollY))
        .toBeGreaterThan(0);
      expect(await queue.evaluate((node) => node.scrollTop)).toBe(0);
    }
  });
});
