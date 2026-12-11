import { test, expect, openRoute } from './fixtures.js';

const EMBEDDING = Array.from({ length: 384 }, (_, index) => (index === 0 ? 1 : 0));
const IMAGE_EMBEDDING = Array.from({ length: 512 }, (_, index) => (index === 0 ? 1 : 0));

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const ITEMS = [
  {
    id: '11111111-1111-1111-1111-111111111111',
    ref_code: 'BS-0001',
    title: 'Black Umbrella at UB_SECURITY',
    category: 'Umbrellas & Rain Gear',
    status: 'held',
    image_url: null,
    holding_office_id: 'UB_SECURITY',
    holding_office_name: 'University of Baguio Security Office',
    counter_hours: 'Mon–Fri, 8:00–17:00',
    office_address: 'University of Baguio, Gen. Luna Road, Baguio',
    created_at: '2026-09-10T00:00:00Z',
    similarity: 0.7,
    text_similarity: 0.7,
    lexical_score: 1,
    score: 0.95,
  },
  {
    id: '22222222-2222-2222-2222-222222222222',
    ref_code: 'BS-0002',
    title: 'Black Umbrella at UB Info Desk',
    category: 'Umbrellas & Rain Gear',
    status: 'held',
    image_url: null,
    holding_office_id: 'UB_INFO_DESK',
    holding_office_name: 'UB Information Desk',
    counter_hours: 'Mon–Fri, 8:00–17:00',
    office_address: 'University of Baguio, Gen. Luna Road, Baguio',
    created_at: '2026-08-10T00:00:00Z',
    similarity: 0.68,
    text_similarity: 0.68,
    lexical_score: 1,
    score: 0.94,
  },
];

test('filters results by holding office and receipt-date range', async ({
  page,
}) => {
  const rpcCalls = [];

  await page.route('**/embed/query', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ vector: EMBEDDING }),
    }),
  );

  await page.route('**/rest/v1/rpc/match_items_two_tower', (route) => {
    const body = route.request().postDataJSON();
    rpcCalls.push(body);

    const filtered = ITEMS.filter(
      (item) =>
        (!body.filter_office ||
          item.holding_office_id === body.filter_office) &&
        (!body.date_from || item.created_at.slice(0, 10) >= body.date_from) &&
        (!body.date_to || item.created_at.slice(0, 10) <= body.date_to),
    );

    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(filtered),
    });
  });

  await openRoute(page, '/search?q=umbrella');

  await expect(
    page.getByRole('heading', { name: 'Black Umbrella at UB_SECURITY' }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', {
      name: 'Black Umbrella at UB Info Desk',
    }),
  ).toBeVisible();
  await expect(page.getByText('2 matches, best first')).toBeVisible();

  await page.getByLabel('Holding office').selectOption('UB_SECURITY');
  await page.getByLabel('Received on or after').fill('2026-09-01');
  await page.getByLabel('Received on or before').fill('2026-09-30');
  await page.getByRole('button', { name: 'Apply filters' }).click();

  await expect(page.getByText('1 match, best first')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Black Umbrella at UB_SECURITY' }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', {
      name: 'Black Umbrella at UB Info Desk',
    }),
  ).toHaveCount(0);

  const applied = rpcCalls.at(-1);
  expect(applied).toMatchObject({
    filter_office: 'UB_SECURITY',
    date_from: '2026-09-01',
    date_to: '2026-09-30',
  });

  await page.getByRole('button', { name: 'Clear filters' }).click();

  await expect(page.getByText('2 matches, best first')).toBeVisible();
  expect(rpcCalls.at(-1)).toMatchObject({
    filter_office: null,
    date_from: null,
    date_to: null,
  });
});

test('rejects a date range whose start is after its end', async ({ page }) => {
  await page.route('**/embed/query', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ vector: EMBEDDING }),
    }),
  );
  await page.route('**/rest/v1/rpc/match_items_two_tower', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ITEMS),
    }),
  );

  await openRoute(page, '/search?q=umbrella');

  await page.getByLabel('Received on or after').fill('2026-09-30');
  await page.getByLabel('Received on or before').fill('2026-09-01');
  await page.getByRole('button', { name: 'Apply filters' }).click();

  await expect(
    page.getByText('The start date must be on or before the end date.'),
  ).toBeVisible();
  expect(page.url()).not.toContain('from=2026-09-30');
});

test('edits the search text from the results page and keeps filters', async ({
  page,
}) => {
  const rpcCalls = [];
  const textQueries = [];

  await page.route('**/embed/query', (route) => {
    textQueries.push(route.request().postData() ?? '');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ vector: EMBEDDING }),
    });
  });
  await page.route('**/rest/v1/rpc/match_items_two_tower', (route) => {
    rpcCalls.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ITEMS),
    });
  });

  await openRoute(page, '/search?q=umbrella');

  await page.getByLabel('Holding office').selectOption('UB_SECURITY');
  await page.getByLabel('Received on or after').fill('2026-09-01');
  await page.getByLabel('Received on or before').fill('2026-09-30');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(/office=UB_SECURITY/);
  await expect(page).toHaveURL(/from=2026-09-01/);
  await expect(page).toHaveURL(/to=2026-09-30/);
  await expect.poll(() => rpcCalls.at(-1)).toMatchObject({
    filter_office: 'UB_SECURITY',
    date_from: '2026-09-01',
    date_to: '2026-09-30',
  });
  const rpcCallsBeforeEdit = rpcCalls.length;

  await page
    .getByRole('searchbox', { name: 'Search held items' })
    .fill('wallet');
  await page.getByRole('button', { name: 'Search', exact: true }).click();

  await expect(page).toHaveURL(/q=wallet/);
  await expect(page).toHaveURL(/office=UB_SECURITY/);
  await expect(page).toHaveURL(/from=2026-09-01/);
  await expect(page).toHaveURL(/to=2026-09-30/);
  await expect.poll(() => rpcCalls.length).toBeGreaterThan(rpcCallsBeforeEdit);
  expect(rpcCalls.at(-1)).toMatchObject({
    filter_office: 'UB_SECURITY',
    date_from: '2026-09-01',
    date_to: '2026-09-30',
  });
  expect(textQueries.at(-1)).toContain('wallet');
});

test('applies filters set but not applied when Search is pressed (#232)', async ({
  page,
}) => {
  const rpcCalls = [];

  await page.route('**/embed/query', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ vector: EMBEDDING }),
    }),
  );
  await page.route('**/rest/v1/rpc/match_items_two_tower', (route) => {
    const body = route.request().postDataJSON();
    rpcCalls.push(body);
    const filtered = ITEMS.filter(
      (item) =>
        (!body.filter_office ||
          item.holding_office_id === body.filter_office) &&
        (!body.date_from || item.created_at.slice(0, 10) >= body.date_from) &&
        (!body.date_to || item.created_at.slice(0, 10) <= body.date_to),
    );
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(filtered),
    });
  });

  await openRoute(page, '/search?q=umbrella');
  await expect(page.getByText('2 matches, best first')).toBeVisible();

  // An office picked but not applied, then Search instead of Apply filters.
  await page.getByLabel('Holding office').selectOption('UB_SECURITY');
  await page.getByRole('button', { name: 'Search', exact: true }).click();

  await expect(page).toHaveURL(/office=UB_SECURITY/);
  await expect(page.getByText('1 match, best first')).toBeVisible();
  expect(rpcCalls.at(-1)).toMatchObject({ filter_office: 'UB_SECURITY' });

  // A range that excludes every item, again with Search.
  await page.getByLabel('Received on or after').fill('2023-01-01');
  await page.getByLabel('Received on or before').fill('2023-01-04');
  await page.getByRole('button', { name: 'Search', exact: true }).click();

  await expect(page).toHaveURL(/from=2023-01-01/);
  await expect(page).toHaveURL(/to=2023-01-04/);
  await expect(page.getByText('No items in that range')).toBeVisible();
  expect(rpcCalls.at(-1)).toMatchObject({
    filter_office: 'UB_SECURITY',
    date_from: '2023-01-01',
    date_to: '2023-01-04',
  });

  // The applied filters survive a refresh.
  const callsBeforeReload = rpcCalls.length;
  await page.reload();
  await expect(page.getByText('No items in that range')).toBeVisible();
  await expect(page.getByLabel('Holding office')).toHaveValue('UB_SECURITY');
  await expect(page.getByLabel('Received on or after')).toHaveValue('2023-01-01');
  await expect(page.getByLabel('Received on or before')).toHaveValue('2023-01-04');
  await expect.poll(() => rpcCalls.length).toBeGreaterThan(callsBeforeReload);
  expect(rpcCalls.at(-1)).toMatchObject({
    filter_office: 'UB_SECURITY',
    date_from: '2023-01-01',
    date_to: '2023-01-04',
  });

  // An impossible range blocks the search and says why.
  const callsBeforeInvalid = rpcCalls.length;
  await page.getByLabel('Received on or after').fill('2023-01-30');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(
    page.getByText('The start date must be on or before the end date.'),
  ).toBeVisible();
  // Focus moves to the date field so the error is reached, not only announced.
  await expect(page.getByLabel('Received on or after')).toBeFocused();
  await expect(page).toHaveURL(/from=2023-01-01/);
  expect(rpcCalls.length).toBe(callsBeforeInvalid);
});

test('drops a retired ?color= from old links and never embeds it (#228)', async ({
  page,
}) => {
  const textQueries = [];

  await page.route('**/embed/query', (route) => {
    textQueries.push(route.request().postData() ?? '');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ vector: EMBEDDING }),
    });
  });
  await page.route('**/rest/v1/rpc/match_items_two_tower', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ITEMS),
    }),
  );

  await openRoute(page, '/search?q=umbrella&color=black');

  await expect(page).toHaveURL(/q=umbrella/);
  await expect(page).not.toHaveURL(/color=/);
  await expect(page.getByText('2 matches, best first')).toBeVisible();
  expect(textQueries.length).toBeGreaterThan(0);
  for (const body of textQueries) expect(body).not.toContain('black');

  // The search bar copies the current params forward; color stays gone.
  await page
    .getByRole('searchbox', { name: 'Search held items' })
    .fill('wallet');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page).toHaveURL(/q=wallet/);
  await expect(page).not.toHaveURL(/color=/);
});

test('keeps the photo when the query is edited from the results page', async ({
  page,
}) => {
  const rpcCalls = [];
  let imageEmbeds = 0;

  await page.route('**/embed/query', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ vector: EMBEDDING }),
    }),
  );
  await page.route('**/embed/image', (route) => {
    imageEmbeds += 1;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ vector: IMAGE_EMBEDDING }),
    });
  });
  await page.route('**/rest/v1/rpc/match_items_two_tower', (route) => {
    rpcCalls.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ITEMS),
    });
  });

  await openRoute(page, '/');
  await page.getByLabel('Describe the item').fill('umbrella');

  const fileChooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add photo' }).click();
  const fileChooser = await fileChooserPromise;
  await fileChooser.setFiles({
    name: 'wallet.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  await expect(page.getByText('wallet.png')).toBeVisible();

  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page).toHaveURL(/q=umbrella/);
  await expect(page.getByText('Photo attached')).toBeVisible();

  await page.getByLabel('Holding office').selectOption('UB_SECURITY');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByText('1 match, best first')).toBeVisible();
  const imageEmbedsBeforeEdit = imageEmbeds;
  const rpcCallsBeforeEdit = rpcCalls.length;
  expect(imageEmbedsBeforeEdit).toBeGreaterThan(0);

  await page
    .getByRole('searchbox', { name: 'Search held items' })
    .fill('wallet');
  await page.getByRole('button', { name: 'Search', exact: true }).click();

  await expect(page).toHaveURL(/q=wallet/);
  await expect(page).toHaveURL(/office=UB_SECURITY/);
  await expect(page.getByText('Photo attached')).toBeVisible();
  await expect.poll(() => rpcCalls.length).toBeGreaterThan(rpcCallsBeforeEdit);
  expect(imageEmbeds).toBeGreaterThan(imageEmbedsBeforeEdit);
  expect(rpcCalls.at(-1)).toMatchObject({ filter_office: 'UB_SECURITY' });
});

test('adds a photo from the results page and keeps filters', async ({ page }) => {
  const rpcCalls = [];

  await page.route('**/embed/query', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ vector: EMBEDDING }),
    }),
  );
  await page.route('**/embed/image', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ vector: IMAGE_EMBEDDING }),
    }),
  );
  await page.route('**/rest/v1/rpc/match_items_two_tower', (route) => {
    rpcCalls.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ITEMS),
    });
  });

  await openRoute(page, '/search?q=umbrella');

  await page.getByLabel('Holding office').selectOption('UB_SECURITY');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(/office=UB_SECURITY/);

  const fileChooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add photo' }).click();
  const fileChooser = await fileChooserPromise;
  await fileChooser.setFiles({
    name: 'wallet.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  await expect(page.getByText('wallet.png')).toBeVisible();

  await page.getByRole('button', { name: 'Search', exact: true }).click();

  await expect(page).toHaveURL(/q=umbrella/);
  await expect(page).toHaveURL(/office=UB_SECURITY/);
  await expect(page.getByText('Photo attached')).toBeVisible();
  expect(rpcCalls.at(-1)).toMatchObject({ filter_office: 'UB_SECURITY' });
});

test('removes a photo carried over from the dashboard', async ({ page }) => {
  const rpcCalls = [];
  let imageEmbeds = 0;

  await page.route('**/embed/query', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ vector: EMBEDDING }),
    }),
  );
  await page.route('**/embed/image', (route) => {
    imageEmbeds += 1;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ vector: IMAGE_EMBEDDING }),
    });
  });
  await page.route('**/rest/v1/rpc/match_items_two_tower', (route) => {
    rpcCalls.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ITEMS),
    });
  });

  await openRoute(page, '/');
  await page.getByLabel('Describe the item').fill('umbrella');

  const fileChooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add photo' }).click();
  const fileChooser = await fileChooserPromise;
  await fileChooser.setFiles({
    name: 'umbrella.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });

  await page.getByRole('button', { name: 'Search', exact: true }).click();

  await expect(page.getByText('Photo attached')).toBeVisible();
  const chip = page.getByText('umbrella.png');
  await expect(chip).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Remove photo' }),
  ).toBeVisible();
  expect(imageEmbeds).toBe(1);
  const embedsBeforeRemoval = imageEmbeds;

  await page.getByRole('button', { name: 'Remove photo' }).click();
  await expect(chip).toHaveCount(0);

  await page.getByRole('button', { name: 'Search', exact: true }).click();

  await expect(page.getByText('Photo attached')).toHaveCount(0);
  await expect(page).toHaveURL(/q=umbrella/);
  expect(imageEmbeds).toBe(embedsBeforeRemoval);
  await expect.poll(() => rpcCalls.at(-1)?.query_image_embedding).toBeNull();
});
