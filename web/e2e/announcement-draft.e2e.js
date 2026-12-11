import { test, expect, openRoute, acceptIntakeTerms } from './fixtures.js';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
/* Every upload is re-encoded to WebP by the bucket (web/src/lib/storage.js), so
 * the photo the clipboard action receives is WebP in production. */
const WEBP_PHOTO = Buffer.from(
  'UklGRhYCAABXRUJQVlA4WAoAAAAgAAAAAQAAAQAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDggKAAAAJABAJ0BKgIAAgABQCYlmAJ0ugADmAD+8NcD/gN18W0y/1XiDM9ZAAA=',
  'base64',
);
const CAPTION = 'A brown leather wallet sitting on a wooden table.';

test.use({ signedInAs: 'office' });

test('drafts, edits and copies a public announcement without private notes', async ({
  page,
}) => {
  const captionRequests = [];
  await page.route('**/caption/image', (route) => {
    captionRequests.push(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: CAPTION }),
    });
  });
  await page.route('**/rest/v1/rpc/submit_staff_custody', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      // US-16: the RPC returns table (ref_code, item_id), so PostgREST sends
      // an array with one row.
      body: JSON.stringify([
        { ref_code: 'BS-0123', item_id: 'e2e-item-announcement' },
      ]),
    }),
  );
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openRoute(page, '/staff/intake');

  await page.locator('form input[type=file]').setInputFiles({
    name: 'wallet.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  await expect(
    page.getByText('Suggested item name from the photo'),
  ).toBeVisible();

  await page.getByLabel('Item Name').fill('Brown leather wallet');
  await page.getByLabel('Category').selectOption('Wallets & Purses');
  await page.getByLabel('Storage location').fill('Locker 2, Bin B');
  await page.getByLabel('Received by').fill('Rosa Reyes');
  await page
    .getByLabel('Private verification notes')
    .fill('Serial 991287 on the inner flap. Contains a bus card and PHP 500.');
  await acceptIntakeTerms(page);
  await page.getByRole('button', { name: 'Take into custody' }).click();

  await expect(
    page.getByRole('heading', { name: 'Item received at the University of Baguio Security Office' }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Announcement draft' }),
  ).toBeVisible();
  const previewPhoto = page.locator('.announcement-draft__photo');
  await expect(previewPhoto).toBeVisible();
  await expect(previewPhoto).toHaveAttribute(
    'alt',
    'Photo of Brown leather wallet',
  );

  const textarea = page.getByLabel('English announcement');
  await expect(textarea).toHaveValue(
    /Found item at University of Baguio Security Office: Brown leather wallet/,
  );
  await expect(page.getByLabel('Filipino announcement')).toHaveValue(
    /May nakitang bagay sa University of Baguio Security Office/,
  );

  const draft = await textarea.inputValue();
  // The staffer typed their own name and never accepted the suggestion, so
  // the draft is built from staff input only (#230) — and exactly one
  // caption request was sent for the item (the intake suggestion).
  expect(draft).not.toContain(CAPTION);
  expect(captionRequests).toHaveLength(1);
  expect(draft).not.toMatch(/BS-0123|991287|bus card|PHP 500/);

  const readClipboard = () => page.evaluate(() =>
    navigator.clipboard.readText().then((text) => text.replace(/\r\n/g, '\n')));

  await page.getByRole('button', { name: 'Copy English' }).click();
  await expect(page.getByRole('button', { name: 'English copied' })).toBeVisible();
  await expect.poll(readClipboard).toBe(draft);

  const edited = 'Brown wallet found near Malcolm Square. Ask at the counter.';
  await textarea.fill(edited);
  await page.getByRole('button', { name: 'Copy English' }).click();
  await expect.poll(readClipboard).toBe(edited);
  await expect(page.getByLabel('Filipino announcement')).toHaveValue(
    /May nakitang bagay sa/,
  );
});

test('copies the photo separately as a PNG for Facebook', async ({ page }) => {
  await page.route('**/caption/image', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: CAPTION }),
    }),
  );
  await page.route('**/rest/v1/rpc/submit_staff_custody', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      // US-16: the RPC returns table (ref_code, item_id), so PostgREST sends
      // an array with one row.
      body: JSON.stringify([
        { ref_code: 'BS-0123', item_id: 'e2e-item-announcement' },
      ]),
    }),
  );
  await page.route('**/storage/v1/object/public/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/webp',
      body: WEBP_PHOTO,
    }),
  );
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => {
    window.__copiedPhoto = { types: [], blobType: null };
    const clipboard = navigator.clipboard;
    if (!clipboard) return;
    Object.defineProperty(clipboard, 'write', {
      configurable: true,
      value: async (items) => {
        window.__copiedPhoto.types.push(...items.flatMap((item) => item.types));
        // The declared MIME key is always image/png, so read the blob itself to
        // prove the WebP source was actually re-encoded.
        const blob = await items[0].getType('image/png');
        window.__copiedPhoto.blobType = blob?.type ?? null;
      },
    });
  });

  await openRoute(page, '/staff/intake');
  await page.locator('form input[type=file]').setInputFiles({
    name: 'wallet.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  await expect(
    page.getByText('Suggested item name from the photo'),
  ).toBeVisible();
  await page.getByLabel('Item Name').fill('Brown leather wallet');
  await page.getByLabel('Category').selectOption('Wallets & Purses');
  await page.getByLabel('Storage location').fill('Locker 2, Bin B');
  await page.getByLabel('Received by').fill('Rosa Reyes');
  // #212: the caption fills Item Name only, so the notes are typed.
  await page
    .getByLabel('Private verification notes')
    .fill('Serial 991287 on the inner flap.');
  await acceptIntakeTerms(page);
  await page.getByRole('button', { name: 'Take into custody' }).click();
  await expect(
    page.getByRole('heading', { name: 'Announcement draft' }),
  ).toBeVisible();

  const photoButton = page.getByRole('button', { name: 'Copy photo (PNG)' });
  await expect(photoButton).toHaveAttribute('aria-disabled', 'false');
  await photoButton.focus();
  await page.keyboard.press('Enter');

  // The clicked button keeps focus while the copy completes.
  await expect(
    page.locator('.announcement-draft__actions button:focus'),
  ).toHaveText(/Photo copied/);

  const copied = await page.evaluate(() => window.__copiedPhoto);
  expect(copied.types).toContain('image/png');
  expect(copied.blobType).toBe('image/png');
});

test('posts a campus ID without the photo, title or caption (#106, #213)', async ({
  page,
}) => {
  const captioned = [];
  await page.route('**/caption/image', (route) => {
    captioned.push(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: 'A UB ID card showing Juan Dela Cruz.' }),
    });
  });
  await page.route('**/rest/v1/rpc/submit_staff_custody', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{ ref_code: 'BS-0124', item_id: 'e2e-item-document' }]),
    }),
  );

  await openRoute(page, '/staff/intake');
  await page.locator('form input[type=file]').setInputFiles({
    name: 'id.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  // The intake suggestion is staff-only; only the receipt draft must not caption.
  await expect(
    page.getByText('Suggested item name from the photo'),
  ).toBeVisible();
  const intakeCaptions = captioned.length;
  await page.getByLabel('Item Name').fill('Juan Dela Cruz UB ID');
  await page.getByLabel('Category').selectOption('Campus IDs & Documents');
  await page.getByLabel('Storage location').fill('Locker 3, Bin C');
  await page.getByLabel('Received by').fill('Rosa Reyes');
  // #212: the caption fills Item Name only, so the notes are typed.
  await page
    .getByLabel('Private verification notes')
    .fill('Student ID, name and number visible.');
  await acceptIntakeTerms(page);
  await page.getByRole('button', { name: 'Take into custody' }).click();

  const draft = page.getByRole('region', { name: 'Announcement draft' });
  await expect(draft.getByLabel('English announcement')).toHaveValue(
    /Found a document or ID at University of Baguio Security Office/,
  );
  await expect(draft.locator('img')).toHaveCount(0);
  await expect(draft.getByRole('button', { name: /Copy photo/ })).toHaveCount(0);
  await expect(draft).toContainText('posted without a photo');
  for (const label of ['English announcement', 'Filipino announcement']) {
    await expect(draft.getByLabel(label)).not.toHaveValue(/juan|dela cruz/i);
  }
  // Let any caption request the draft would have started reach the route.
  await page.waitForLoadState('networkidle');
  expect(captioned).toHaveLength(intakeCaptions);
});

test('a dismissed caption never reaches the announcement draft (#230)', async ({
  page,
}) => {
  const captionRequests = [];
  await page.route('**/caption/image', (route) => {
    captionRequests.push(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: CAPTION }),
    });
  });
  await page.route('**/rest/v1/rpc/submit_staff_custody', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        { ref_code: 'BS-0125', item_id: 'e2e-item-dismissed-caption' },
      ]),
    }),
  );
  await openRoute(page, '/staff/intake');
  await page.locator('form input[type=file]').setInputFiles({
    name: 'wallet.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  await expect(page.getByText(CAPTION)).toBeVisible();

  await page.getByRole('button', { name: 'Dismiss' }).click();
  await page.getByLabel('Item Name').fill('Maya wallet with strap');
  await page.getByLabel('Category').selectOption('Wallets & Purses');
  await page.getByLabel('Storage location').fill('Locker 2, Bin B');
  await page.getByLabel('Received by').fill('Rosa Reyes');
  await page
    .getByLabel('Private verification notes')
    .fill('Blue lining, card slot in front.');
  await acceptIntakeTerms(page);
  await page.getByRole('button', { name: 'Take into custody' }).click();

  const draft = page.getByRole('region', { name: 'Announcement draft' });
  await expect(draft.getByLabel('English announcement')).toHaveValue(
    /Maya wallet with strap/,
  );
  await expect(draft.getByLabel('English announcement')).not.toHaveValue(
    /wooden table/,
  );
  await expect(draft.getByLabel('Filipino announcement')).not.toHaveValue(
    /wooden table/,
  );
  // Let any caption request the draft would have started reach the route.
  await page.waitForLoadState('networkidle');
  expect(captionRequests).toHaveLength(1);
});

test('an accepted caption is reused by the announcement draft (#230)', async ({
  page,
}) => {
  const captionRequests = [];
  await page.route('**/caption/image', (route) => {
    captionRequests.push(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: CAPTION }),
    });
  });
  await page.route('**/rest/v1/rpc/submit_staff_custody', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        { ref_code: 'BS-0126', item_id: 'e2e-item-accepted-caption' },
      ]),
    }),
  );
  await openRoute(page, '/staff/intake');
  await page.locator('form input[type=file]').setInputFiles({
    name: 'wallet.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  await expect(page.getByText(CAPTION)).toBeVisible();
  await page.getByRole('button', { name: 'Use this description' }).click();

  await page.getByLabel('Category').selectOption('Wallets & Purses');
  await page.getByLabel('Storage location').fill('Locker 2, Bin B');
  await page.getByLabel('Received by').fill('Rosa Reyes');
  await page
    .getByLabel('Private verification notes')
    .fill('Blue lining, card slot in front.');
  await acceptIntakeTerms(page);
  await page.getByRole('button', { name: 'Take into custody' }).click();

  const draft = page.getByRole('region', { name: 'Announcement draft' });
  await expect(draft.getByLabel('English announcement')).toHaveValue(
    new RegExp(CAPTION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  );
  await page.waitForLoadState('networkidle');
  expect(captionRequests).toHaveLength(1);
});

test('keeps the full caption when the auto-filled name is kept (#252 review)', async ({
  page,
}) => {
  const captionRequests = [];
  const submits = [];
  await page.route('**/caption/image', (route) => {
    captionRequests.push(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ caption: CAPTION }),
    });
  });
  await page.route('**/rest/v1/rpc/submit_staff_custody', (route) => {
    submits.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        { ref_code: 'BS-0127', item_id: 'e2e-item-autofilled-caption' },
      ]),
    });
  });
  await openRoute(page, '/staff/intake');
  await page.locator('form input[type=file]').setInputFiles({
    name: 'wallet.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });

  // The caption auto-fills the empty Item Name; staff keep it as-is without
  // pressing "Use this description".
  await expect(page.getByLabel('Item Name')).toHaveValue(CAPTION);

  await page.getByLabel('Category').selectOption('Wallets & Purses');
  await page.getByLabel('Storage location').fill('Locker 2, Bin B');
  await page.getByLabel('Received by').fill('Rosa Reyes');
  await page
    .getByLabel('Private verification notes')
    .fill('Blue lining, card slot in front.');
  await acceptIntakeTerms(page);
  await page.getByRole('button', { name: 'Take into custody' }).click();

  const draft = page.getByRole('region', { name: 'Announcement draft' });
  await expect(draft.getByLabel('English announcement')).toHaveValue(
    new RegExp(CAPTION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  );
  await page.waitForLoadState('networkidle');
  expect(captionRequests).toHaveLength(1);
  expect(submits).toHaveLength(1);
  expect(submits[0].p_ai_caption).toBe(CAPTION);
});
