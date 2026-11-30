import { readFile } from 'node:fs/promises';
import { test, expect, OFFICE, openRoute } from './fixtures.js';

/*
 * US-30: the central admin's usage report at /admin/usage-report.
 *
 * Counts per office for a date range, a totals row, and CSV/PDF exports that
 * carry the same counts and no claimant, finder or ID details. Light and dark
 * axe runs come from a11y.e2e.js through ROUTES.
 */

const SECOND_OFFICE = {
  ...OFFICE,
  id: 'UB_LIBRARY',
  name: 'University of Baguio Library',
  auth_user_id: 'user-office-2',
};

const REPORT = [
  {
    office_id: OFFICE.id,
    office_name: OFFICE.name,
    items_logged: 5,
    items_released: 2,
    items_paid_to_finder: 1,
    items_currently_held: 3,
    // Never sent by the RPC; proves the page renders only the counts.
    claimant_name: 'Secret Claimant',
  },
  {
    office_id: SECOND_OFFICE.id,
    office_name: SECOND_OFFICE.name,
    items_logged: 2,
    items_released: 0,
    items_paid_to_finder: 0,
    items_currently_held: 4,
  },
];

function json(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

async function mockReport(page, { rows = REPORT, status = 200 } = {}) {
  const requests = [];
  await page.route('**/rest/v1/offices*', (route) => {
    const url = new URL(route.request().url());
    return json(
      route,
      url.searchParams.has('auth_user_id') ? null : [OFFICE, SECOND_OFFICE],
    );
  });
  await page.route('**/rest/v1/rpc/get_usage_report', (route) => {
    requests.push(route.request().postDataJSON());
    return status === 200
      ? json(route, rows)
      : json(route, { message: 'database unavailable' }, status);
  });
  return requests;
}

function officeRow(page, name) {
  return page.getByRole('row').filter({
    has: page.getByRole('rowheader', { name, exact: true }),
  });
}

test.describe('central admin usage report', () => {
  test.use({ signedInAs: 'admin' });

  test('runs for this campus month and shows counts with a total', async ({
    page,
    pageErrors,
  }) => {
    // 06:05 UTC on Nov 29 is 14:05 in Manila.
    await page.clock.setFixedTime(new Date('2026-11-29T06:05:00Z'));
    const requests = await mockReport(page);

    await openRoute(page, '/admin/usage-report');

    expect(requests[0]).toEqual({
      p_start_date: '2026-11-01',
      p_end_date: '2026-11-29',
      p_office_id: null,
    });
    await expect(officeRow(page, OFFICE.name).getByRole('cell')).toHaveText([
      '5',
      '2',
      '1',
      '3',
    ]);
    await expect(
      officeRow(page, 'All offices total').getByRole('cell'),
    ).toHaveText(['7', '2', '1', '7']);
    await expect(page.getByText('Secret Claimant')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  test('re-runs for a chosen range and office', async ({ page }) => {
    const requests = await mockReport(page, { rows: [REPORT[1]] });
    await openRoute(page, '/admin/usage-report');

    await page.getByLabel('From', { exact: true }).fill('2026-10-01');
    await page.getByLabel('To', { exact: true }).fill('2026-10-31');
    await page.getByLabel('Offices', { exact: true }).selectOption(SECOND_OFFICE.id);
    await page.getByRole('button', { name: 'Run report' }).click();

    await expect.poll(() => requests.length).toBe(2);
    expect(requests[1]).toEqual({
      p_start_date: '2026-10-01',
      p_end_date: '2026-10-31',
      p_office_id: SECOND_OFFICE.id,
    });
    await expect(
      page.getByText(`${SECOND_OFFICE.name}, 2026-10-01 to 2026-10-31`),
    ).toBeVisible();
  });

  test('stops a reversed range before it reaches the server', async ({ page }) => {
    const requests = await mockReport(page);
    await openRoute(page, '/admin/usage-report');

    await page.getByLabel('From', { exact: true }).fill('2026-11-30');
    await page.getByLabel('To', { exact: true }).fill('2026-11-01');
    await page.getByRole('button', { name: 'Run report' }).click();

    await expect(
      page.getByText('The start date must be on or before the end date.'),
    ).toBeVisible();
    await expect(page.getByLabel('From', { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(requests).toHaveLength(1);
  });

  test('exports the on-screen counts as CSV without private details', async ({
    page,
  }) => {
    await mockReport(page);
    await openRoute(page, '/admin/usage-report');
    await expect(officeRow(page, OFFICE.name)).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(
      /^usage-report-\d{4}-\d{2}-01_to_\d{4}-\d{2}-\d{2}\.csv$/,
    );

    const csv = await readFile(await download.path(), 'utf8');
    const lines = csv.split('\r\n');
    expect(lines).toContain('Office,Logged,Released to owner,Paid to finder,Held now');
    expect(lines).toContain(`${OFFICE.name},5,2,1,3`);
    expect(lines).toContain(`${SECOND_OFFICE.name},2,0,0,4`);
    expect(lines).toContain('Total,7,2,1,7');
    expect(lines).toContain('Offices,All offices');
    expect(csv).not.toContain('Secret Claimant');
    expect(csv).not.toContain(OFFICE.id);
  });

  test('exports the same counts as a PDF', async ({ page }) => {
    await mockReport(page);
    await openRoute(page, '/admin/usage-report');
    await expect(officeRow(page, OFFICE.name)).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export PDF' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^usage-report-.*\.pdf$/);

    const pdf = await readFile(await download.path(), 'latin1');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(pdf).toContain('Usage report');
    expect(pdf).toContain(OFFICE.name);
    expect(pdf).not.toContain('Secret Claimant');
    await expect(page.getByRole('button', { name: 'Export PDF' })).toBeEnabled();
  });

  test('offers a retry when the report cannot load', async ({ page }) => {
    const requests = await mockReport(page, { status: 500 });
    await openRoute(page, '/admin/usage-report');

    await expect(
      page.getByRole('heading', { name: 'Could not load the usage report' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export CSV' })).toBeDisabled();

    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => requests.length).toBe(2);
  });

  test('fits the viewport without sideways scrolling', async ({ page }) => {
    await mockReport(page);
    await openRoute(page, '/admin/usage-report');
    await expect(officeRow(page, OFFICE.name)).toBeVisible();

    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('keeps its column headers for screen readers at every width', async ({
    page,
  }) => {
    await mockReport(page);
    await openRoute(page, '/admin/usage-report');
    await expect(officeRow(page, OFFICE.name)).toBeVisible();

    // Phones stack the rows and hide the header row on screen, but it must
    // stay in the accessibility tree so each count keeps its column header.
    await expect(
      page.getByRole('table').getByRole('columnheader'),
    ).toHaveText(['Office', 'Logged', 'Released to owner', 'Paid to finder', 'Held now']);
  });

  test('is linked from the office directory', async ({ page }) => {
    await mockReport(page);
    await openRoute(page, '/admin/offices');
    await page.getByRole('link', { name: 'Usage report' }).click();
    await expect(page).toHaveURL(/\/admin\/usage-report$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Usage report');
  });
});

test.describe('usage report for an office login', () => {
  test.use({ signedInAs: 'office' });

  test('is refused without calling the report', async ({ page }) => {
    const requests = [];
    await page.route('**/rest/v1/rpc/get_usage_report', (route) => {
      requests.push(route.request().postDataJSON());
      return json(route, []);
    });

    await openRoute(page, '/admin/usage-report');

    await expect(
      page.getByRole('heading', { name: 'Central admin only' }),
    ).toBeVisible();
    expect(requests).toHaveLength(0);
  });
});
