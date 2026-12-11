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

function ok(json) {
  return { json };
}

test.describe('lost report submission receipt', () => {
  test('shows only the reference code and counter guidance, with no close link', async ({
    page,
  }) => {
    // A server that predates #193 still returns a close_key. The client must
    // ignore it, so the assertions below guard against it ever rendering.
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

    const heading = page.getByRole('heading', {
      name: 'Save your reference code',
    });
    await expect(heading).toBeVisible();
    // The confirmation is announced and focusable via aria-labelledby.
    const panel = page.locator('.receipt-panel');
    await expect(panel).toHaveAttribute('role', 'status');
    await expect(panel).toHaveAttribute('aria-labelledby', /.+/);
    await expect(page.locator('.receipt')).toHaveText('LR-0100');
    await expect(page.locator('.receipt')).toBeFocused();
    await expect(
      page.getByText(/quote it at the Security Office counter/i),
    ).toBeVisible();

    // Issue #193: no private close link, copy button, warning or key value.
    await expect(page.getByLabel('Private close link')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /close link/i })).toHaveCount(
      0,
    );
    await expect(page.getByText(/shown only once/i)).toHaveCount(0);
    const body = await page.locator('.receipt-panel').innerText();
    expect(body).not.toContain('/close-report');
    expect(body).not.toContain('secret-close-key');
    expect(body).not.toMatch(/close_key/i);

    // The client must not receive or send a close key either.
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      p_description: 'Blue backpack with a logo',
      p_area_route: 'Session Road',
      p_contact_info: null,
      p_image_url: null,
    });
    expect(calls[0].p_date_lost).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(calls[0].p_embedding).toHaveLength(512);
    // Issue 188: a blank optional time is omitted, so the row stays null.
    expect(calls[0]).not.toHaveProperty('p_time_lost');
    expect(Object.keys(calls[0]).some((key) => /close/i.test(key))).toBe(false);
  });

  for (const { name, time, expected } of [
    { name: 'without a time', time: '', expected: undefined },
    { name: 'with an optional time', time: '14:30', expected: '14:30' },
  ]) {
    test(`submits ${name}`, async ({ page }) => {
      const submissions = await mockRpc(page, 'submit_lost_report', () =>
        ok([{ ref_code: 'LR-0100' }]),
      );

      await openRoute(page, '/report/lost');

      // The optional time sits beside the date, is not required, and is not
      // coupled to the date's future limit.
      const timeInput = page.getByLabel('Time lost');
      await expect(timeInput).toHaveAttribute('type', 'time');
      await expect(timeInput).not.toHaveAttribute('required');
      await expect(timeInput).not.toHaveAttribute('max');
      await expect(timeInput).toHaveAttribute(
        'aria-describedby',
        /.+/,
      );

      // Beside the date: the two sit on the same line at tablet and wider, and
      // stack without horizontal overflow on phones.
      const dateBox = (await page.getByLabel('Date lost').boundingBox());
      const timeBox = await timeInput.boundingBox();
      if (page.viewportSize().width >= 512) {
        expect(Math.abs(timeBox.y - dateBox.y)).toBeLessThan(dateBox.height);
      } else {
        expect(timeBox.y).toBeGreaterThan(dateBox.y);
      }
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);

      await page.getByLabel('What did you lose?').fill('Blue backpack');
      await page.getByLabel('Where do you think you lost it?').fill('Session Road');
      if (time) await timeInput.fill(time);
      await page.locator('form [type=submit]').click();

      await expect(
        page.getByRole('heading', { name: 'Save your reference code' }),
      ).toBeVisible();
      expect(submissions).toHaveLength(1);
      if (expected) {
        expect(submissions[0].p_time_lost).toBe(expected);
      } else {
        expect(submissions[0]).not.toHaveProperty('p_time_lost');
      }
    });
  }

  test('offers a single Home action and returns to the landing page', async ({
    page,
  }) => {
    await mockRpc(page, 'submit_lost_report', () =>
      ok([{ ref_code: 'LR-0100' }]),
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
});

test.describe('public self-close page is retired', () => {
  test('a legacy close link no longer renders a close form or calls a close RPC', async ({
    page,
  }) => {
    const closeCalls = [];
    await page.route(
      '**/rest/v1/rpc/close_lost_report_by_key',
      async (route) => {
        closeCalls.push(route.request().postDataJSON());
        await route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'PGRST202', message: 'Not found' }),
        });
      },
    );

    await openRoute(page, '/close-report?ref=LR-0100&key=secret-close-key');

    // The route is gone, so the catch-all shows "Page not found". No close
    // form, heading or confirmation exists.
    await expect(
      page.getByRole('heading', { name: 'Page not found' }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Close your lost report' }),
    ).toHaveCount(0);
    await expect(page.getByLabel('Private close key')).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Confirm Close Report' }),
    ).toHaveCount(0);

    // Loading an old link must never close anything.
    expect(closeCalls).toHaveLength(0);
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

  test('looks up a ref code and closes only after confirmation', async ({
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
      page.getByRole('heading', { name: 'Close Lost Report (Counter Lookup)' }),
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

    // A reason is required before the close is sent (US-44).
    expect(closes).toHaveLength(0);
    await panel.getByRole('radio', { name: 'Invalid or spam' }).check();
    await page.getByRole('button', { name: 'Yes, close report' }).click();

    await expect(
      page.getByText(/Report closed\. Offices will no longer match/i),
    ).toBeFocused();
    expect(closes).toEqual([
      { p_ref_code: 'LR-0100', p_reason: 'invalid', p_note: null },
    ]);
  });

  // Issue 188: the time the citizen gave is shown beside the date, and a
  // report filed without one simply omits the row.
  for (const { name, time_lost, shown } of [
    { name: 'shows the optional time lost', time_lost: '14:30:00', shown: '2:30 pm' },
    { name: 'omits the time row when none was given', time_lost: null, shown: null },
  ]) {
    test(name, async ({ page }) => {
      await mockRpc(page, 'staff_lookup_lost_report', () =>
        ok([{ ...foundReport, time_lost }]),
      );

      await openRoute(page, '/staff/items');
      await page.getByLabel('Student or visitor reference code').fill('LR-0100');
      await page.getByRole('button', { name: 'Look Up' }).click();

      const panel = page.locator('.counter-close__report');
      await expect(panel.getByText('Blue backpack with a logo')).toBeVisible();
      await expect(panel.getByText('10 Nov 2026')).toBeVisible();
      if (shown) {
        await expect(panel.getByText('Time lost', { exact: true })).toBeVisible();
        await expect(panel.getByText(shown)).toBeVisible();
      } else {
        await expect(panel.getByText('Time lost')).toHaveCount(0);
      }
    });
  }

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
