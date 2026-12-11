import { test, expect, openRoute } from './fixtures.js';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test.use({ signedInAs: 'office' });

async function fillIntake(page) {
  await page.locator('form input[type=file]').setInputFiles({
    name: 'wallet.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  await page.getByLabel('Item Name').fill('Brown leather wallet');
  await page.getByLabel('Category').selectOption('Wallets & Purses');
  await page.getByLabel('Storage location').fill('Locker 2, Bin B');
  await page.getByLabel('Received by').fill('Rosa Reyes');
  await page
    .getByLabel('Private verification notes')
    .fill('Torn inner lining, serial 991287.');
}

const acknowledgement = (page) =>
  page.getByRole('checkbox', {
    name: /I have read and accept the terms and handling rules/i,
  });

test('blocks intake until the terms acknowledgement is checked', async ({
  page,
}) => {
  const submits = [];
  await page.route('**/rest/v1/rpc/submit_staff_custody', (route) => {
    submits.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{ ref_code: 'BS-0390', item_id: 'e2e-terms' }]),
    });
  });
  await page.route('**/caption/image', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: 'A brown leather wallet on a counter.' }),
    }),
  );

  await openRoute(page, '/staff/intake');
  await fillIntake(page);

  const box = acknowledgement(page);
  await expect(box).not.toBeChecked();
  await expect(box).toHaveAttribute('required', '');

  await page.getByRole('button', { name: 'Take into custody' }).click();

  await expect(
    page.getByText(
      'Read and accept the terms and handling rules before recording the item.',
    ),
  ).toBeVisible();
  await expect(box).toBeFocused();
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  expect(submits).toHaveLength(0);
});

test('records the accepted terms version and resets the checkbox', async ({
  page,
}) => {
  const submits = [];
  await page.route('**/rest/v1/rpc/submit_staff_custody', (route) => {
    submits.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{ ref_code: 'BS-0391', item_id: 'e2e-terms' }]),
    });
  });
  await page.route('**/caption/image', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: 'A brown leather wallet on a counter.' }),
    }),
  );
  await page.route('**/rest/v1/rpc/match_lost_reports', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: '[]',
    }),
  );

  await openRoute(page, '/staff/intake');
  await fillIntake(page);

  // The full terms open in a new tab so the half-filled form is not lost.
  const termsLink = page.getByRole('link', {
    name: 'Read the full terms and handling rules',
  });
  await expect(termsLink).toHaveAttribute('target', '_blank');
  await expect(termsLink).toHaveAttribute('rel', 'noopener noreferrer');

  const box = acknowledgement(page);
  await box.check();
  await expect(box).toBeChecked();
  await page.getByRole('button', { name: 'Take into custody' }).click();

  await expect(
    page.getByRole('heading', {
      name: 'Item received at the University of Baguio Security Office',
    }),
  ).toBeVisible();
  expect(submits).toHaveLength(1);
  expect(submits[0]).toMatchObject({ p_terms_version: '2026-12-08' });

  await page.getByRole('button', { name: 'Record another item' }).click();
  await expect(acknowledgement(page)).not.toBeChecked();
});
