import { test, expect, openRoute } from './fixtures.js';

const CLOSE_MESSAGE = 'Report not found or invalid close link.';
const RETRY_MESSAGE = 'Unable to reach the server right now. Please try again.';

/**
 * Answer one Supabase RPC before the fixture's catch-all sees it, recording the
 * exact JSON body so a test can assert what the app sent, not just how often.
 */
async function mockRpc(page, name, handler) {
  const calls = [];
  await page.route(`**/rest/v1/rpc/${name}`, async (route) => {
    const request = route.request();
    calls.push(request.postDataJSON());
    const body = await handler(request);
    await route.fulfill({
      status: body.status ?? 200,
      contentType: 'application/json',
      body: JSON.stringify(body.json),
    });
  });
  return calls;
}

function ok(json) {
  return { json };
}

function failure(code, message, status = 400) {
  return { status, json: { code, message } };
}

test.describe('lost report submission receipt', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('shows the reference code and copies the private close link', async ({
    page,
  }) => {
    const calls = await mockRpc(page, 'submit_lost_report', () =>
      ok([{ ref_code: 'LR-0100', close_key: 'secret-close-key' }]),
    );

    await openRoute(page, '/report/lost');
    await page
      .getByLabel('What did you lose?')
      .fill('Blue backpack with a logo');
    await page
      .getByLabel('Where do you think you lost it?')
      .fill('Session Road');
    await page.locator('form [type=submit]').click();

    await expect(
      page.getByRole('heading', { name: 'Save your reference code' }),
    ).toBeVisible();
    await expect(page.locator('.receipt')).toHaveText('LR-0100');

    const closeLink = page.getByLabel('Private close link');
    await expect(closeLink).toHaveValue(
      /\/close-report\?ref=LR-0100&key=secret-close-key$/,
    );
    await expect(page.getByText(/shown only once/i)).toBeVisible();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      p_description: 'Blue backpack with a logo',
      p_area_route: 'Session Road',
      p_contact_info: null,
      p_image_url: null,
    });
    expect(calls[0].p_date_lost).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(calls[0].p_embedding).toHaveLength(512);

    await page.getByRole('button', { name: 'Copy close link' }).click();
    await expect(page.getByRole('button', { name: 'Copied!' })).toBeVisible();
    await expect(page.getByText('Private close link copied.')).toBeVisible();

    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard).toContain(
      '/close-report?ref=LR-0100&key=secret-close-key',
    );
  });

  test('offers a single Home action and returns to the landing page', async ({
    page,
  }) => {
    await mockRpc(page, 'submit_lost_report', () =>
      ok([{ ref_code: 'LR-0100', close_key: 'secret-close-key' }]),
    );

    await openRoute(page, '/report/lost');
    await page.getByLabel('What did you lose?').fill('Blue backpack');
    await page
      .getByLabel('Where do you think you lost it?')
      .fill('Session Road');
    await page.locator('form [type=submit]').click();

    const actions = page.locator('.receipt-actions');
    await expect(actions.getByRole('link')).toHaveCount(1);
    await expect(actions.getByRole('button')).toHaveCount(0);

    await actions.getByRole('link', { name: 'Home' }).click();

    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole('heading', { name: 'Find what you lost.' }),
    ).toBeVisible();
  });

  test('selects the link when the clipboard is blocked', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: () => Promise.reject(new Error('clipboard blocked')),
          readText: () => Promise.resolve(''),
        },
      });
    });
    await mockRpc(page, 'submit_lost_report', () =>
      ok([{ ref_code: 'LR-0100', close_key: 'secret-close-key' }]),
    );

    await openRoute(page, '/report/lost');
    await page.getByLabel('What did you lose?').fill('Blue backpack');
    await page
      .getByLabel('Where do you think you lost it?')
      .fill('Session Road');
    await page.locator('form [type=submit]').click();

    await page.getByRole('button', { name: 'Copy close link' }).click();

    await expect(page.getByText(/Copy is blocked here.*Ctrl\+C/)).toBeVisible();
    const closeLink = page.getByLabel('Private close link');
    await expect(closeLink).toBeFocused();
    const [start, end, length] = await closeLink.evaluate((input) => [
      input.selectionStart,
      input.selectionEnd,
      input.value.length,
    ]);
    expect([start, end]).toEqual([0, length]);
  });
});

test.describe('public self-close page', () => {
  test('never closes on load and sends both secrets only after confirmation', async ({
    page,
  }) => {
    const calls = await mockRpc(page, 'close_lost_report_by_key', () =>
      ok([
        {
          ref_code: 'LR-0100',
          status: 'closed',
          closed_at: '2026-11-15T08:00:00Z',
        },
      ]),
    );

    await openRoute(page, '/close-report?ref=LR-0100&key=secret-close-key');

    await expect(
      page.getByRole('heading', { name: 'Close your lost report' }),
    ).toBeVisible();
    await expect(page.getByLabel('Reference code')).toHaveValue('LR-0100');
    await expect(page.getByLabel('Private close key')).toHaveValue(
      'secret-close-key',
    );
    expect(calls).toHaveLength(0);

    await page.getByRole('button', { name: 'Confirm Close Report' }).click();

    await expect(
      page.getByRole('heading', { name: 'Report closed' }),
    ).toBeVisible();
    await expect(page.getByText(/Offices will no longer match/i)).toBeVisible();
    expect(calls).toEqual([
      { p_ref_code: 'LR-0100', p_close_key: 'secret-close-key' },
    ]);
  });

  test('is idempotent when the report was already closed', async ({ page }) => {
    const calls = await mockRpc(page, 'close_lost_report_by_key', () =>
      ok([
        {
          ref_code: 'LR-0100',
          status: 'closed',
          closed_at: '2026-11-01T00:00:00Z',
        },
      ]),
    );

    await openRoute(page, '/close-report?ref=LR-0100&key=secret-close-key');
    await page.getByRole('button', { name: 'Confirm Close Report' }).click();

    await expect(
      page.getByRole('heading', { name: 'Report closed' }),
    ).toBeVisible();
    await expect(
      page.getByText('Opening this link again will not change anything.'),
    ).toBeVisible();
    // No error and no second write: the RPC returned the existing closure.
    await expect(page.locator('.form-error')).toHaveCount(0);
    expect(calls).toHaveLength(1);
  });

  test('shows the identical error for a wrong key, a missing key and an unknown ref', async ({
    page,
  }) => {
    const calls = await mockRpc(page, 'close_lost_report_by_key', () =>
      failure('P0002', CLOSE_MESSAGE),
    );

    const messages = [];

    await openRoute(page, '/close-report?ref=LR-0100&key=wrong-key');
    await page.getByRole('button', { name: 'Confirm Close Report' }).click();
    await expect(page.locator('.form-error')).toBeVisible();
    messages.push((await page.locator('.form-error').innerText()).trim());

    await openRoute(page, '/close-report?ref=LR-9999&key=any-key');
    await page.getByRole('button', { name: 'Confirm Close Report' }).click();
    await expect(page.locator('.form-error')).toBeVisible();
    messages.push((await page.locator('.form-error').innerText()).trim());

    // Missing key: the page refuses before touching the network.
    await openRoute(page, '/close-report?ref=LR-0100');
    await page.getByRole('button', { name: 'Confirm Close Report' }).click();
    await expect(page.locator('.form-error')).toBeVisible();
    messages.push((await page.locator('.form-error').innerText()).trim());

    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      p_ref_code: 'LR-0100',
      p_close_key: 'wrong-key',
    });
    expect(messages[0]).toBe(CLOSE_MESSAGE);
    expect(new Set(messages).size).toBe(1);
  });

  test('moves focus to the error alert on the first failure', async ({
    page,
  }) => {
    await mockRpc(page, 'close_lost_report_by_key', () =>
      failure('P0002', CLOSE_MESSAGE),
    );

    await openRoute(page, '/close-report?ref=LR-0100&key=wrong-key');
    await page.getByRole('button', { name: 'Confirm Close Report' }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toBeFocused();
    await expect(alert).toHaveText(CLOSE_MESSAGE);

    // The inputs point at the alert so a screen reader reads it with the field.
    await expect(page.getByLabel('Reference code')).toHaveAttribute(
      'aria-describedby',
      /.+/,
    );
    await expect(page.getByLabel('Reference code')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });

  test('offers a retry instead of calling an outage an invalid link', async ({
    page,
  }) => {
    await mockRpc(page, 'close_lost_report_by_key', () =>
      failure('500', 'Internal Server Error', 500),
    );

    await openRoute(page, '/close-report?ref=LR-0100&key=secret-close-key');
    await page.getByRole('button', { name: 'Confirm Close Report' }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText(RETRY_MESSAGE);
    await expect(alert).not.toHaveText(CLOSE_MESSAGE);
  });
});

test.describe('staff counter lookup', () => {
  test.use({ signedInAs: 'office' });

  // An over-sharing row: the UI must not render the extra fields even when a
  // stale deployment still sends them.
  const foundReport = {
    ref_code: 'LR-0100',
    description: 'Blue backpack with a logo',
    area_route: 'Session Road',
    date_lost: '2026-11-10',
    status: 'open',
    contact_info: '0917 000 0000',
    close_key: 'secret-close-key',
    created_at: '2026-11-10T08:00:00Z',
  };

  test('looks up a ref code and closes only after choosing a reason', async ({
    page,
  }) => {
    const lookups = await mockRpc(page, 'staff_lookup_lost_report', () =>
      ok([foundReport]),
    );
    const closes = await mockRpc(page, 'staff_close_lost_report', () =>
      ok([
        {
          ref_code: 'LR-0100',
          status: 'closed',
          closed_at: '2026-11-15T08:00:00Z',
        },
      ]),
    );

    await openRoute(page, '/staff/items');
    await expect(
      page.getByRole('heading', {
        name: 'Find a lost report by reference code',
      }),
    ).toBeVisible();

    await page.getByLabel('Student or visitor reference code').fill('lr-0100');
    await page.getByRole('button', { name: 'Look Up' }).click();

    await expect(page.getByText('Blue backpack with a logo')).toBeVisible();
    await expect(page.getByText('Session Road')).toBeVisible();
    await expect(page.getByText('open', { exact: true })).toBeVisible();
    expect(closes).toHaveLength(0);

    expect(lookups).toEqual([{ p_ref_code: 'LR-0100' }]);

    // PII and the bearer secret must never reach the DOM.
    const panel = page.locator('.counter-close');
    await expect(panel.getByText('0917 000 0000')).toHaveCount(0);
    await expect(panel.getByText('secret-close-key')).toHaveCount(0);
    expect(await panel.innerText()).not.toMatch(/close_key|contact_info/i);

    await page.getByRole('button', { name: 'Close Report' }).click();
    await expect(
      panel.getByText('Close this report for the student or visitor?'),
    ).toBeVisible();

    // A reason is required before the close is sent.
    expect(closes).toHaveLength(0);
    await panel.getByRole('radio', { name: 'Invalid or spam' }).check();
    await page.getByRole('button', { name: 'Yes, close report' }).click();

    await expect(
      panel.getByText(/Report closed\. Offices will no longer match/i),
    ).toBeVisible();
    expect(closes).toEqual([
      { p_ref_code: 'LR-0100', p_reason: 'invalid', p_note: null },
    ]);
  });

  test('leaves a report that is not open untouched', async ({ page }) => {
    const lookups = await mockRpc(page, 'staff_lookup_lost_report', () =>
      ok([{ ...foundReport, status: 'resolved' }]),
    );
    const closes = await mockRpc(page, 'staff_close_lost_report', () =>
      ok([{ ref_code: 'LR-0100', status: 'resolved', closed_at: null }]),
    );

    await openRoute(page, '/staff/items');
    await page.getByLabel('Student or visitor reference code').fill('LR-0100');
    await page.getByRole('button', { name: 'Look Up' }).click();

    await expect(
      page.getByText('This report is resolved; there is nothing to close.'),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Close Report' }),
    ).toHaveCount(0);
    expect(lookups).toHaveLength(1);
    expect(closes).toHaveLength(0);
  });

  test('reports a ref code that does not exist', async ({ page }) => {
    const lookups = await mockRpc(page, 'staff_lookup_lost_report', () =>
      ok([]),
    );

    await openRoute(page, '/staff/items');
    await page.getByLabel('Student or visitor reference code').fill('LR-9999');
    await page.getByRole('button', { name: 'Look Up' }).click();

    await expect(
      page.getByText('No lost report found for that reference code.'),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Close Report' }),
    ).toHaveCount(0);
    expect(lookups).toEqual([{ p_ref_code: 'LR-9999' }]);
  });
});

test.describe('open lost-report queue', () => {
  test.use({ signedInAs: 'office' });

  const queue = [
    {
      id: 'report-2',
      ref_code: 'LR-0103',
      description: 'Black wallet with a student ID',
      image_url: null,
      area_route: 'Rizal Park',
      date_lost: '2026-11-12',
      created_at: '2026-11-12T09:30:00Z',
      // Never rendered: the mapping narrows a stale over-sharing response.
      contact_info: '0917 000 0001',
      close_key: 'secret-close-key',
    },
    {
      id: 'report-1',
      ref_code: 'LR-0100',
      description: 'Blue backpack with a logo',
      image_url: 'https://example.test/backpack.webp',
      area_route: 'Session Road',
      date_lost: '2026-11-10',
      created_at: '2026-11-10T08:00:00Z',
    },
  ];

  test('lists every open report newest first without contact details', async ({
    page,
  }) => {
    await mockRpc(page, 'staff_list_open_lost_reports', () => ok(queue));

    await openRoute(page, '/staff/items');

    await expect(
      page.getByRole('heading', { name: 'Open lost reports' }),
    ).toBeVisible();
    await expect(page.getByText('2 open reports')).toBeVisible();

    const rows = page.locator('.lost-report');
    await expect(rows).toHaveCount(2);
    // Newest first.
    await expect(page.locator('.lost-report__ref')).toHaveText([
      /LR-0103$/,
      /LR-0100$/,
    ]);

    const newest = rows.first();
    await expect(
      newest.getByText('Black wallet with a student ID'),
    ).toBeVisible();
    await expect(newest.getByText('Rizal Park')).toBeVisible();
    await expect(newest.getByText('12 Nov 2026')).toHaveCount(2);

    const withPhoto = rows.nth(1);
    await expect(withPhoto.locator('.lost-report__photo')).toHaveAttribute(
      'src',
      'https://example.test/backpack.webp',
    );

    const queueRegion = page.locator('.lost-reports');
    await expect(queueRegion.getByText('0917 000 0001')).toHaveCount(0);
    expect(await queueRegion.innerText()).not.toMatch(
      /close_key|contact_info/i,
    );
  });

  test('closes a report from the queue with its reason', async ({ page }) => {
    await mockRpc(page, 'staff_list_open_lost_reports', () => ok(queue));
    const closes = await mockRpc(page, 'staff_close_lost_report', () =>
      ok([
        {
          ref_code: 'LR-0100',
          status: 'closed',
          closed_at: '2026-11-15T08:00:00Z',
        },
      ]),
    );

    await openRoute(page, '/staff/items');
    await page.getByRole('button', { name: 'Close report LR-0100' }).click();

    const form = page.locator('.lost-report__close');
    await form.getByRole('radio', { name: 'Duplicate report' }).check();
    expect(closes).toHaveLength(0);
    await form.getByRole('button', { name: 'Close report' }).click();

    await expect(
      page.getByText('Report LR-0100 closed as duplicate report.'),
    ).toBeVisible();
    await expect(page.locator('.lost-report')).toHaveCount(1);
    await expect(
      page.getByRole('button', { name: 'Close report LR-0100' }),
    ).toHaveCount(0);
    expect(closes).toEqual([
      { p_ref_code: 'LR-0100', p_reason: 'duplicate', p_note: null },
    ]);
  });

  test('requires a note when the reason is other', async ({ page }) => {
    await mockRpc(page, 'staff_list_open_lost_reports', () => ok([queue[1]]));
    const closes = await mockRpc(page, 'staff_close_lost_report', () =>
      ok([
        {
          ref_code: 'LR-0100',
          status: 'closed',
          closed_at: '2026-11-15T08:00:00Z',
        },
      ]),
    );

    await openRoute(page, '/staff/items');
    await page.getByRole('button', { name: 'Close report LR-0100' }).click();

    const form = page.locator('.lost-report__close');
    await form.getByRole('radio', { name: 'Other' }).check();
    await form.getByRole('button', { name: 'Close report' }).click();

    await expect(
      form.getByText('Add a short note for the other reason.'),
    ).toBeVisible();
    expect(closes).toHaveLength(0);

    await form.getByLabel('Note').fill('Reported twice for the same bag');
    await form.getByRole('button', { name: 'Close report' }).click();

    await expect(page.locator('.lost-report')).toHaveCount(0);
    expect(closes).toEqual([
      {
        p_ref_code: 'LR-0100',
        p_reason: 'other',
        p_note: 'Reported twice for the same bag',
      },
    ]);
  });

  test('shows a retry state when the queue cannot load', async ({ page }) => {
    await mockRpc(page, 'staff_list_open_lost_reports', () =>
      failure('42501', 'permission denied', 403),
    );

    await openRoute(page, '/staff/items');

    await expect(
      page.getByRole('heading', { name: 'Could not load open lost reports' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  });
});
