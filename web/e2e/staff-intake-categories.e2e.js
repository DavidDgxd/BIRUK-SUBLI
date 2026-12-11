import { test, expect, openRoute, acceptIntakeTerms } from './fixtures.js';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test.use({ signedInAs: 'office' });

// #213: the dropdown offers only the reviewed concrete list, hints carry the
// examples and handling note for the selected category, and 'Other' cannot be
// submitted until the private notes actually identify the item.
test('category list, examples hint and the Other gate', async ({ page }) => {
  const submits = [];
  await page.route('**/rest/v1/rpc/submit_staff_custody', (route) => {
    submits.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify([{ ref_code: 'BS-0413', item_id: 'e2e-category-item' }]),
    });
  });
  await page.route('**/caption/image', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: 'A small mystery object.' }),
    }),
  );

  await openRoute(page, '/staff/intake');

  const category = page.getByLabel('Category');
  const options = await category.locator('option').allTextContents();
  expect(options).toEqual([
    'Choose a category…',
    'Electronics & Gadgets',
    'Wallets & Purses',
    'Cash',
    'Government IDs & Documents',
    'Campus IDs & Documents',
    'Keys & Keychains',
    'Bags & Luggage',
    'Eyewear',
    'Jewelry & Watches',
    'Clothing & Uniforms',
    'Books & School Supplies',
    'Umbrellas & Rain Gear',
    'Water Bottles & Tumblers',
    'Sports & PE Equipment',
    'Food & Perishables',
    'Other',
  ]);
  expect(options).not.toContain('General');
  expect(options).not.toContain('Documents / IDs');

  await category.selectOption('Electronics & Gadgets');
  await expect(page.getByText(/Examples: phones, tablets and laptops/)).toBeVisible();
  await expect(page.getByText(/Valuable — store it securely/)).toBeVisible();

  await category.selectOption('Other');
  await expect(page.getByText(/Only when nothing else fits/)).toBeVisible();

  await page.getByLabel('Item Name').fill('Charm on a cord');
  await page.getByLabel('Storage location').fill('Locker 4, Bin A');
  await page.getByLabel('Received by').fill('Rosa Reyes');
  await page.locator('form input[type=file]').setInputFiles({
    name: 'charm.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  const notes = page.getByLabel('Private verification notes');
  await notes.fill('tiny');
  await page.getByLabel('Date received').fill('2026-12-04');
  await acceptIntakeTerms(page);
  await page.getByRole('button', { name: 'Take into custody' }).click();

  await expect(page.getByText(/For “Other”, describe the item/)).toBeVisible();
  await expect(notes).toBeFocused();
  expect(submits).toHaveLength(0);

  await notes.fill('Red enamel charm shaped like a star on a black cord.');
  await page.getByRole('button', { name: 'Take into custody' }).click();

  await expect(
    page.getByRole('heading', { name: 'Item received at the University of Baguio Security Office' }),
  ).toBeVisible();
  expect(submits).toHaveLength(1);
  expect(submits[0]).toMatchObject({ p_category: 'Other' });
});
