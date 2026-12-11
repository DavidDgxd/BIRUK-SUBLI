import { test, expect, openRoute, acceptIntakeTerms } from './fixtures.js';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

// Distinct from the text vector the fixture returns, so p_embedding can only be
// their average if the reused report photo was embedded.
const IMAGE_VECTOR = Array.from({ length: 512 }, (_, index) =>
  index === 1 ? 1 : 0,
);

const REPORT = {
  id: '22222222-2222-2222-2222-222222222222',
  ref_code: 'FR-0201',
  short_note: 'Black folding umbrella with a wooden handle',
  found_location: 'Malcolm Square, near the stage',
  found_date: '2026-09-30',
  finder_contact: '0917 000 0000',
  image_url: 'https://example.test/report-a.webp',
  created_at: '2026-09-30T08:00:00Z',
};

async function mockReport(page, onConvert = () => {}) {
  let converted = false;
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
    onConvert(route.request().postDataJSON());
    converted = true;
    // US-16: table (ref_code, item_id) arrives as a one-row array.
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        { ref_code: 'BS-0201', item_id: 'e2e-item-reused-caption' },
      ]),
    });
  });
  await page.route(REPORT.image_url, (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1PX }),
  );
  await page.route('**/embed/image', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ vector: IMAGE_VECTOR }),
    }),
  );
}

async function fillRequiredFields(page) {
  await page.getByLabel('Category').selectOption('Umbrellas & Rain Gear');
  await page.getByLabel('Storage location').fill('Locker 2, Bin B');
  await page.getByLabel('Received by').fill('Rosa Reyes');
  // #212: the caption fills Item Name only, so the notes must be typed.
  await page
    .getByLabel('Private verification notes')
    .fill('Wooden handle, small tear near the canopy.');
}

test.describe('staff intake reused-photo caption', () => {
  test.use({ signedInAs: 'office' });

  test('captions a reused report photo and submits the accepted suggestion', async ({
    page,
  }) => {
    const suggestion = 'A black folding umbrella with a wooden handle.';
    const submissions = [];

    await mockReport(page, (body) => submissions.push(body));
    await page.route('**/caption/image', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ caption: suggestion }),
      }),
    );

    await openRoute(page, '/staff/intake');

    const captionRequest = page.waitForResponse('**/caption/image');
    await page.getByRole('button', { name: /FR-0201/ }).click();
    expect((await captionRequest).status()).toBe(200);

    await expect(
      page.getByText('Suggested item name from the photo'),
    ).toBeVisible();
    await expect(page.locator('.caption-suggestion__text')).toHaveText(
      suggestion,
    );

    // Prefilled reports keep their note in both fields; the caption never
    // overwrites a staffer-facing value until explicitly accepted.
    const itemName = page.getByLabel('Item Name');
    const notes = page.getByLabel('Private verification notes');
    await expect(itemName).toHaveValue(REPORT.short_note);
    await expect(notes).toHaveValue(REPORT.short_note);

    await page.getByRole('button', { name: 'Use this description' }).click();
    await expect(itemName).toHaveValue(suggestion);
    await expect(notes).toHaveValue(REPORT.short_note);

    await fillRequiredFields(page);
    await acceptIntakeTerms(page);
    await page.getByRole('button', { name: 'Take into custody' }).click();

    await expect(page.getByText('BS-0201')).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({
      p_found_report_id: REPORT.id,
      p_ai_caption: suggestion,
    });

    // Fixture text vector [1, 0, …] averaged with the reused photo [0, 1, …].
    expect(submissions[0].p_embedding[0]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(submissions[0].p_embedding[1]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(
      submissions[0].p_embedding
        .slice(2)
        .every((value) => Math.abs(value) < 1e-12),
    ).toBe(true);
  });

  test('surfaces retry for a reused photo when the caption service fails', async ({
    page,
  }) => {
    const suggestion = 'A black folding umbrella with a wooden handle.';
    const submissions = [];
    let attempts = 0;

    await mockReport(page, (body) => submissions.push(body));
    await page.route('**/caption/image', (route) => {
      attempts += 1;
      if (attempts === 1) {
        return route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ detail: 'model offline' }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ caption: suggestion }),
      });
    });

    await openRoute(page, '/staff/intake');

    const firstRequest = page.waitForResponse('**/caption/image');
    await page.getByRole('button', { name: /FR-0201/ }).click();
    expect((await firstRequest).status()).toBe(503);

    await expect(page.getByText('We could not read this photo.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(page.locator('.form-error')).toHaveCount(0);
    await expect(page.getByLabel('Item Name')).toHaveValue(REPORT.short_note);
    await expect(page.getByLabel('Private verification notes')).toHaveValue(
      REPORT.short_note,
    );

    const retryRequest = page.waitForResponse('**/caption/image');
    await page.getByRole('button', { name: 'Try again' }).click();
    expect((await retryRequest).status()).toBe(200);

    await expect(page.locator('.caption-suggestion__text')).toHaveText(
      suggestion,
    );
    await expect(page.getByLabel('Item Name')).toHaveValue(REPORT.short_note);
    await expect(page.getByLabel('Private verification notes')).toHaveValue(
      REPORT.short_note,
    );
    await page.getByRole('button', { name: 'Use this description' }).click();
    await expect(page.getByLabel('Item Name')).toHaveValue(suggestion);

    await fillRequiredFields(page);
    await acceptIntakeTerms(page);
    await page.getByRole('button', { name: 'Take into custody' }).click();

    await expect(page.getByText('BS-0201')).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({
      p_found_report_id: REPORT.id,
      p_ai_caption: suggestion,
    });
  });

  test('does not submit the caption when staff ignore the suggestion', async ({
    page,
  }) => {
    const suggestion = 'A black folding umbrella with a wooden handle.';
    const submissions = [];

    await mockReport(page, (body) => submissions.push(body));
    await page.route('**/caption/image', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ caption: suggestion }),
      }),
    );

    await openRoute(page, '/staff/intake');

    const captionRequest = page.waitForResponse('**/caption/image');
    await page.getByRole('button', { name: /FR-0201/ }).click();
    await captionRequest;

    await expect(page.locator('.caption-suggestion__text')).toHaveText(
      suggestion,
    );
    await expect(
      page.getByRole('button', { name: 'Use this description' }),
    ).toBeVisible();

    await fillRequiredFields(page);
    await acceptIntakeTerms(page);
    await page.getByRole('button', { name: 'Take into custody' }).click();

    await expect(page.getByText('BS-0201')).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({
      p_found_report_id: REPORT.id,
      p_ai_caption: null,
    });
  });

  test('drops the suggestion and submits no caption when staff dismiss it', async ({
    page,
  }) => {
    const submissions = [];

    await mockReport(page, (body) => submissions.push(body));
    await page.route('**/caption/image', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ caption: 'A black folding umbrella.' }),
      }),
    );

    await openRoute(page, '/staff/intake');

    const captionRequest = page.waitForResponse('**/caption/image');
    await page.getByRole('button', { name: /FR-0201/ }).click();
    await captionRequest;

    await page.getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.locator('.caption-suggestion')).toHaveCount(0);

    await fillRequiredFields(page);
    await acceptIntakeTerms(page);
    await page.getByRole('button', { name: 'Take into custody' }).click();

    await expect(page.getByText('BS-0201')).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({
      p_found_report_id: REPORT.id,
      p_ai_caption: null,
    });
  });

  test('submits the accepted caption after the staffer edits the item name', async ({
    page,
  }) => {
    const suggestion = 'A black folding umbrella with a wooden handle.';
    const editedName = 'Folding umbrella, black, scratched handle';
    const submissions = [];

    await mockReport(page, (body) => submissions.push(body));
    await page.route('**/caption/image', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ caption: suggestion }),
      }),
    );

    await openRoute(page, '/staff/intake');

    const captionRequest = page.waitForResponse('**/caption/image');
    await page.getByRole('button', { name: /FR-0201/ }).click();
    await captionRequest;

    await page.getByRole('button', { name: 'Use this description' }).click();

    const itemName = page.getByLabel('Item Name');
    await expect(itemName).toHaveValue(suggestion);
    await itemName.fill(editedName);
    await expect(itemName).toHaveValue(editedName);

    await fillRequiredFields(page);
    await acceptIntakeTerms(page);
    await page.getByRole('button', { name: 'Take into custody' }).click();

    await expect(page.getByText('BS-0201')).toBeVisible();
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({
      p_found_report_id: REPORT.id,
      p_title: editedName,
      p_ai_caption: suggestion,
    });
  });
});
