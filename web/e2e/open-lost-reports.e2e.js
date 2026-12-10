import { test, expect, openRoute } from './fixtures.js';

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

test.describe('open lost-report queue (US-44)', () => {
  test.use({ signedInAs: 'office' });

  test('lists every open report newest first without contact details', async ({
    page,
  }) => {
    await mockRpc(page, 'staff_list_open_lost_reports', () => ({
      json: queue,
    }));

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
    expect(await queueRegion.innerText()).not.toMatch(/contact_info/i);
  });

  test('closes a report from the queue with its reason', async ({ page }) => {
    await mockRpc(page, 'staff_list_open_lost_reports', () => ({
      json: queue,
    }));
    const closes = await mockRpc(page, 'staff_close_lost_report', () => ({
      json: [
        {
          ref_code: 'LR-0100',
          status: 'closed',
          closed_at: '2026-11-15T08:00:00Z',
        },
      ],
    }));

    await openRoute(page, '/staff/items');
    await page.getByRole('button', { name: 'Close report LR-0100' }).click();

    const form = page.locator('.lost-report__close');
    await form.getByRole('radio', { name: 'Duplicate report' }).check();
    expect(closes).toHaveLength(0);
    await form.getByRole('button', { name: 'Close report' }).click();

    await expect(page.getByText('Report LR-0100 closed.')).toBeFocused();
    await expect(page.locator('.lost-report')).toHaveCount(1);
    await expect(
      page.getByRole('button', { name: 'Close report LR-0100' }),
    ).toHaveCount(0);
    expect(closes).toEqual([
      { p_ref_code: 'LR-0100', p_reason: 'duplicate', p_note: null },
    ]);
  });

  test('removes a queue row closed through the lookup panel', async ({
    page,
  }) => {
    await mockRpc(page, 'staff_list_open_lost_reports', () => ({
      json: [queue[1]],
    }));
    await mockRpc(page, 'staff_lookup_lost_report', () => ({
      json: [{ ...queue[1], status: 'open' }],
    }));
    const closes = await mockRpc(page, 'staff_close_lost_report', () => ({
      json: [
        {
          ref_code: 'LR-0100',
          status: 'closed',
          closed_at: '2026-11-15T08:00:00Z',
        },
      ],
    }));

    await openRoute(page, '/staff/items');
    await expect(page.locator('.lost-report')).toHaveCount(1);

    const panel = page.locator('.counter-close');
    await page.getByLabel('Student or visitor reference code').fill('LR-0100');
    await panel.getByRole('button', { name: 'Look Up' }).click();
    await panel.getByRole('button', { name: 'Close Report' }).click();
    await panel.getByRole('radio', { name: 'Invalid or spam' }).check();
    await panel.getByRole('button', { name: 'Yes, close report' }).click();

    // The queue shares the closure, so it does not need a reload.
    await expect(page.locator('.lost-report')).toHaveCount(0);
    await expect(
      page.getByRole('heading', { name: 'No open lost reports' }),
    ).toBeVisible();
    expect(closes).toHaveLength(1);
  });

  test('requires a note when the reason is other', async ({ page }) => {
    await mockRpc(page, 'staff_list_open_lost_reports', () => ({
      json: [queue[1]],
    }));
    const closes = await mockRpc(page, 'staff_close_lost_report', () => ({
      json: [
        {
          ref_code: 'LR-0100',
          status: 'closed',
          closed_at: '2026-11-15T08:00:00Z',
        },
      ],
    }));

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
    await mockRpc(page, 'staff_list_open_lost_reports', () => ({
      status: 403,
      json: { code: '42501', message: 'permission denied' },
    }));

    await openRoute(page, '/staff/items');

    await expect(
      page.getByRole('heading', { name: 'Could not load open lost reports' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  });
});
