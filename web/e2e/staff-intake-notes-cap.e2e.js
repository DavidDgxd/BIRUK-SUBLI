import { test, expect, openRoute } from './fixtures.js';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const TEXT_VECTOR = Array.from({ length: 512 }, (_, index) =>
  index === 0 ? 1 : 0,
);
const IMAGE_VECTOR = Array.from({ length: 512 }, (_, index) =>
  index === 1 ? 1 : 0,
);

// The e2e note must be longer than the 100-character cap and be a self-report
// so the prefill path is what seeds the textarea.
const LONG_REPORT = {
  id: '11111111-1111-1111-1111-111111111111',
  ref_code: 'FR-0202',
  short_note: `${'Blue umbrella with a wooden handle and a small tear near the canopy ring '.repeat(
    3,
  )}`.trim(),
  found_location: 'Session Road, near the cathedral',
  found_date: '2026-09-30',
  finder_contact: '0917 000 0000',
  image_url: 'https://example.test/found-report.webp',
  created_at: '2026-09-30T08:00:00Z',
};

test.describe('private verification notes cap (issue 202)', () => {
  test.use({ signedInAs: 'office' });

  test('shows the remaining count and refuses a long note in the UI', async ({
    page,
  }) => {
    await openRoute(page, '/staff/intake');

    const notes = page.getByLabel('Private verification notes');
    const counter = page.locator('.field__counter');

    // The declared browser limit is 100 characters, not the old 1,000.
    await expect(notes).toHaveAttribute('maxLength', '100');

    // The counter lives in the hint paragraph that aria-describedby points to,
    // so a screen reader hears both the helper text and the count.
    await expect(counter).toHaveText('100 characters remaining');
    const describedBy = await notes.getAttribute('aria-describedby');
    const hintId = describedBy.split(' ')[0];
    await expect(page.locator(`#${hintId}`)).toContainText(
      '100 characters remaining',
    );

    await notes.fill('Wooden handle, small tear near the canopy');
    await expect(counter).toHaveText('59 characters remaining');

    // Pasting more than 100 characters is cut off by maxLength: the field can
    // never hold more than the cap.
    await notes.fill('a'.repeat(150));
    await expect(notes).toHaveValue('a'.repeat(100));
    await expect(counter).toHaveText('0 characters remaining');
  });

  test('caps a long self-report prefill at 100 characters', async ({ page }) => {
    expect(LONG_REPORT.short_note.length).toBeGreaterThan(100);

    await page.route('https://example.test/found-report.webp', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: PNG_1PX,
      }),
    );
    await page.route('**/rest/v1/found_reports**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([LONG_REPORT]),
      }),
    );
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

    await page.getByRole('button', { name: /FR-0202/ }).click();
    await expect(
      page.getByText('Pre-filled from self-report FR-0202'),
    ).toBeVisible();

    const notes = page.getByLabel('Private verification notes');
    const value = await notes.inputValue();
    expect(value.length).toBeLessThanOrEqual(100);
    expect(value.startsWith('Blue umbrella with a wooden handle')).toBe(true);
    expect(LONG_REPORT.short_note.startsWith(value)).toBe(true);
    await expect(page.locator('.field__counter')).toHaveText(
      `${100 - value.length} characters remaining`,
    );
  });
});
