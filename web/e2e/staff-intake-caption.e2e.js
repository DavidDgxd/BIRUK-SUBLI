import { test, expect, openRoute, acceptIntakeTerms } from './fixtures.js';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test.use({ signedInAs: 'office' });

test('places the photo upload first, directly above Item Name', async ({
  page,
}) => {
  await openRoute(page, '/staff/intake');

  const photoField = page.locator('form input[type=file]');
  const itemName = page.getByLabel('Item Name');

  await expect(photoField).toBeAttached();
  await expect(itemName).toBeVisible();

  const photoFieldHandle = await photoField.elementHandle();
  const itemNameHandle = await itemName.elementHandle();

  const photoPrecedesItemName = await page.evaluate(
    ([photo, name]) =>
      Boolean(
        photo.compareDocumentPosition(name) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    [photoFieldHandle, itemNameHandle],
  );
  expect(photoPrecedesItemName).toBe(true);

  const firstControlIsPhotoUpload = await page.evaluate(() => {
    const form = document.querySelector('form');
    const controls = Array.from(
      form.querySelectorAll('button, input, select, textarea, a[href]'),
    ).filter((control) => control.tabIndex >= 0 && !control.disabled);
    const first = controls[0];
    return Boolean(first && first.textContent?.includes('Add photo'));
  });
  expect(firstControlIsPhotoUpload).toBe(true);

  const photoBox = await page
    .getByRole('button', { name: /Add photo/ })
    .boundingBox();
  const itemNameBox = await itemName.boundingBox();
  expect(photoBox.y).toBeLessThan(itemNameBox.y);
});

test('fills Item Name from the photo and leaves the notes empty', async ({
  page,
}) => {
  const suggestion = 'A brown leather wallet sitting on a table.';

  await page.route('**/caption/image', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: suggestion }),
    }),
  );

  await openRoute(page, '/staff/intake');

  const itemName = page.getByLabel('Item Name');
  const notes = page.getByLabel('Private verification notes');
  const nameField = page.locator('.field').filter({ has: itemName });

  await page.locator('form input[type=file]').setInputFiles({
    name: 'wallet.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });

  // The suggestion belongs in the Item Name field, announced next to it.
  await expect(
    nameField.getByText('Suggested item name from the photo'),
  ).toBeVisible();
  await expect(page.locator('.caption-suggestion__text')).toHaveText(suggestion);
  await expect(itemName).toHaveValue(suggestion);
  // The private notes are never auto-filled.
  await expect(notes).toHaveValue('');

  // Staff can still edit the name freely.
  await itemName.fill('Brown leather wallet');
  await expect(itemName).toHaveValue('Brown leather wallet');
});

test('does not overwrite an Item Name the staffer already typed', async ({
  page,
}) => {
  const suggestion = 'A black umbrella.';

  await page.route('**/caption/image', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: suggestion }),
    }),
  );

  await openRoute(page, '/staff/intake');

  const itemName = page.getByLabel('Item Name');
  const notes = page.getByLabel('Private verification notes');
  await itemName.fill('Umbrella, black, wooden handle');
  await notes.fill('Serial number 1234 on the handle.');

  await page.locator('form input[type=file]').setInputFiles({
    name: 'umbrella.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });

  await expect(page.locator('.caption-suggestion__text')).toHaveText(suggestion);
  await expect(itemName).toHaveValue('Umbrella, black, wooden handle');
  await expect(notes).toHaveValue('Serial number 1234 on the handle.');

  await page.getByRole('button', { name: 'Use this description' }).click();
  await expect(itemName).toHaveValue(suggestion);
});

test('clears a stale suggestion from Item Name when the photo is removed', async ({
  page,
}) => {
  const suggestion = 'A blue backpack.';

  await page.route('**/caption/image', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: suggestion }),
    }),
  );

  await openRoute(page, '/staff/intake');

  const itemName = page.getByLabel('Item Name');

  await page.locator('form input[type=file]').setInputFiles({
    name: 'bag.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  await expect(itemName).toHaveValue(suggestion);

  await page.getByRole('button', { name: 'Remove photo' }).click();

  await expect(itemName).toHaveValue('');
  await expect(page.locator('.caption-suggestion')).toHaveCount(0);
});

test('submits the accepted caption as p_ai_caption with a staff-edited p_title', async ({
  page,
}) => {
  const suggestion = 'A brown leather wallet sitting on a table.';
  const editedName = 'Brown leather wallet';
  const submissions = [];

  await page.route('**/caption/image', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: suggestion }),
    }),
  );
  await page.route('**/rest/v1/rpc/submit_staff_custody', (route) => {
    submissions.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        { ref_code: 'BS-0301', item_id: 'e2e-item-caption-payload' },
      ]),
    });
  });

  await openRoute(page, '/staff/intake');

  await page.locator('form input[type=file]').setInputFiles({
    name: 'wallet.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  await expect(page.getByLabel('Item Name')).toHaveValue(suggestion);

  await page.getByRole('button', { name: 'Use this description' }).click();
  await page.getByLabel('Item Name').fill(editedName);
  await page.getByLabel('Category').selectOption('Wallets & Purses');
  await page.getByLabel('Storage location').fill('Locker 2, Bin B');
  await page.getByLabel('Received by').fill('Rosa Reyes');
  await page
    .getByLabel('Private verification notes')
    .fill('Torn inner lining, serial 991287.');
  await acceptIntakeTerms(page);
  await page.getByRole('button', { name: 'Take into custody' }).click();

  await expect(page.getByText('BS-0301')).toBeVisible();
  expect(submissions).toHaveLength(1);
  expect(submissions[0]).toMatchObject({
    p_title: editedName,
    p_ai_caption: suggestion,
    p_description: 'Torn inner lining, serial 991287.',
  });
});
