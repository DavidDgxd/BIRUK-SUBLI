import { test, expect, openRoute, acceptIntakeTerms } from './fixtures.js';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test.use({ signedInAs: 'office' });

test('food & perishables shows handling rules before submit and is posted by category', async ({
  page,
}) => {
  const submits = [];
  await page.route('**/rest/v1/rpc/submit_staff_custody', (route) => {
    submits.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify([{ ref_code: 'BS-0402', item_id: 'e2e-perishable-item' }]),
    });
  });
  await page.route('**/caption/image', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: 'A chicken sandwich in a paper bag.' }),
    }),
  );

  await openRoute(page, '/staff/intake');
  await page.getByLabel('Category').selectOption('Food & Perishables');

  const notice = page.locator('.handling-notice');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('Food & Perishables handling');
  await expect(notice).toContainText('designated food shelf or fridge');
  await expect(notice).toContainText('until the counter closes today');
  await expect(notice).toContainText('photo is still required');
  await expect(notice).toContainText('dispose of it under food-safety rules');

  await page.getByLabel('Item Name').fill('Chicken sandwich');
  await page.getByLabel('Storage location').fill('Pantry shelf 1');
  await page.getByLabel('Received by').fill('Rosa Reyes');
  await page.locator('form input[type=file]').setInputFiles({
    name: 'sandwich.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  await page
    .getByLabel('Private verification notes')
    .fill('Paper bag from the cafeteria, unopened.');
  await page.getByLabel('Date received').fill('2026-12-04');
  await acceptIntakeTerms(page);
  await page.getByRole('button', { name: 'Take into custody' }).click();

  await expect(
    page.getByRole('heading', { name: 'Item received at the University of Baguio Security Office' }),
  ).toBeVisible();
  expect(submits).toHaveLength(1);
  expect(submits[0]).toMatchObject({
    p_category: 'Food & Perishables',
    p_date_received: '2026-12-04',
  });

  const english = await page.getByLabel('English announcement').inputValue();
  expect(english).toContain('Category: Food & Perishables');
  expect(english).toContain('held only until the counter closes today');
});
