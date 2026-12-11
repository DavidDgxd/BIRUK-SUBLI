import AxeBuilder from '@axe-core/playwright';
import { test, expect, openRoute, OFFICE } from './fixtures.js';

const ITEM_ID = '77777777-7777-7777-7777-777777777777';
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function openCashItem(
  page,
  {
    rewardDate = '2026-05-20',
    finderName = 'Ana Reyes',
    cashAmount = 1500,
    isHighValueCash,
  } = {},
) {
  await page.route('**/rest/v1/rpc/get_item_public', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify([
        {
          id: ITEM_ID,
          ref_code: 'BS-0201',
          title: 'Envelope of cash',
          category: 'Cash',
          status: 'held',
          image_url: null,
          holding_office_id: OFFICE.id,
          holding_office_name: OFFICE.name,
          counter_hours: OFFICE.counter_hours,
          office_address: OFFICE.address,
          created_at: '2026-05-20T01:00:00Z',
        },
      ]),
    }),
  );
  await page.route('**/rest/v1/items?**', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        is_cash: true,
        cash_amount: cashAmount,
        is_high_value_cash:
          isHighValueCash ?? Number(cashAmount) >= 1000,
        reward_date: rewardDate,
        finder_name: finderName,
      }),
    }),
  );

  await openRoute(page, `/items/${ITEM_ID}`);
  return page.getByRole('form', { name: 'Release cash reward to finder' });
}

test.describe('finder cash reward payout (US-34)', () => {
  test.use({ signedInAs: 'office' });

  test('shows the payout panel at the full amount and the Art. 720 notice', async ({
    page,
    pageErrors,
  }) => {
    const payout = await openCashItem(page);

    await expect(
      page.getByRole('heading', {
        name: 'Release Cash Reward to Finder (Art. 719)',
      }),
    ).toBeVisible();
    await expect(payout.getByLabel('Finder name')).toHaveValue('Ana Reyes');
    await expect(payout).toContainText('1,500.00');
    await expect(payout).toContainText('No share or deduction');
    await expect(payout.getByLabel('Last 4 digits of ID')).toHaveAttribute(
      'maxlength',
      '4',
    );
    await expect(payout).toContainText('Only the last 4 digits are stored');

    const release = page.getByRole('form', { name: 'Release item to claimant' });
    await expect(release).toContainText('Civil Code Art. 720');
    await expect(release).toContainText(/150\.00 of .*1,500\.00/);
    await expect(
      release.getByLabel('Pending payout cancellation reason'),
    ).toBeVisible();
    await expect(
      release.getByLabel('1/10th Finder Reward Receipt Number'),
    ).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('names every missing payout field before calling the RPC', async ({
    page,
  }) => {
    const calls = [];
    await page.route('**/rest/v1/rpc/release_cash_reward_to_finder', (route) => {
      calls.push(route.request().postDataJSON());
      return route.fulfill({ contentType: 'application/json', body: 'null' });
    });
    const payout = await openCashItem(page);
    const submit = payout.getByRole('button', { name: 'Pay finder in full' });

    await payout.getByLabel('Finder name').fill('   ');
    await submit.click();
    await expect(payout).toContainText("Enter the finder's name.");

    await payout.getByLabel('Finder name').fill('Ana Reyes');
    await submit.click();
    await expect(payout).toContainText('Enter the ID type the finder presented.');

    await payout.getByLabel('ID type').fill('National ID (PhilSys)');
    await submit.click();
    await expect(payout).toContainText(
      "Enter the last 4 digits of the finder's ID number.",
    );

    await payout.getByLabel('Last 4 digits of ID').fill('12ab');
    await submit.click();
    await expect(payout).toContainText(
      'Enter only the last 4 digits of the ID number.',
    );

    await payout.getByLabel('Last 4 digits of ID').fill('4921');
    await submit.click();
    await expect(payout).toContainText('Enter the payout receipt number.');

    await payout.getByLabel('Receipt number').fill('OR-719-0091');
    await submit.click();
    await expect(payout).toContainText(
      'Enter your name as the staff paying out this reward.',
    );

    expect(calls).toHaveLength(0);
  });

  test('records the payout, then shows the receipt as a terminal state', async ({
    page,
  }) => {
    const calls = [];
    await page.route('**/rest/v1/rpc/release_cash_reward_to_finder', (route) => {
      calls.push(route.request().postDataJSON());
      return route.fulfill({ contentType: 'application/json', body: 'null' });
    });
    const payout = await openCashItem(page, { cashAmount: 1250.5 });

    await payout.getByLabel('ID type').fill('Student ID');
    await payout.getByLabel('Last 4 digits of ID').fill('0042');
    await payout.getByLabel('Receipt number').fill('OR-719-0088');
    await payout.getByLabel('Paid out by').fill('Juan Dela Cruz');
    await payout.getByRole('button', { name: 'Pay finder in full' }).click();

    await expect.poll(() => calls.length).toBe(1);
    expect(calls[0]).toMatchObject({
      p_item_id: ITEM_ID,
      p_finder_name: 'Ana Reyes',
      p_id_type: 'Student ID',
      p_id_last4: '0042',
      p_receipt_number: 'OR-719-0088',
      p_paid_out_by_name: 'Juan Dela Cruz',
    });

    const receipt = page.getByRole('region', { name: 'Finder payout recorded' });
    await expect(receipt).toBeVisible();
    await expect(receipt).toContainText('Ana Reyes');
    await expect(receipt).toContainText('Student ID');
    await expect(receipt).toContainText('••••0042');
    await expect(receipt).toContainText('OR-719-0088');
    await expect(receipt).toContainText('Juan Dela Cruz');
    await expect(receipt).toContainText('1,250.50');
    await expect(receipt).toContainText(OFFICE.name);
    await expect(receipt).toContainText(/\d{1,2} \w{3} \d{4}/);

    // The forms are gone for the rest of the visit: the payout is terminal.
    await expect(
      page.getByRole('form', { name: 'Release cash reward to finder' }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('form', { name: 'Release item to claimant' }),
    ).toHaveCount(0);
    await expect(page.getByText('Paid to finder')).toBeVisible();

    // The payout form that had focus is gone, so focus moves to the
    // confirmation instead of falling back to the page body.
    await expect(
      page.getByRole('status').filter({ hasText: 'Cash reward paid to the finder.' }),
    ).toBeFocused();
  });

  test('explains the refusal when the reward date has not arrived', async ({
    page,
  }) => {
    await page.route('**/rest/v1/rpc/release_cash_reward_to_finder', (route) =>
      route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({
          code: '55000',
          message:
            'The six-month reward date for item has not arrived yet.',
        }),
      }),
    );
    const payout = await openCashItem(page);

    await payout.getByLabel('ID type').fill('Passport');
    await payout.getByLabel('Last 4 digits of ID').fill('4921');
    await payout.getByLabel('Receipt number').fill('OR-719-0090');
    await payout.getByLabel('Paid out by').fill('Juan Dela Cruz');
    await payout.getByRole('button', { name: 'Pay finder in full' }).click();

    await expect(payout).toContainText('has not arrived yet');
    await expect(
      page.getByRole('region', { name: 'Finder payout recorded' }),
    ).toHaveCount(0);
  });

  test('leaves before-reward-date cash on the ordinary release path', async ({
    page,
    pageErrors,
  }) => {
    const payout = await openCashItem(page, { rewardDate: '2099-01-01' });

    await expect(payout).toHaveCount(0);
    const release = page.getByRole('form', { name: 'Release item to claimant' });
    await expect(release).toBeVisible();
    await expect(release).not.toContainText('Pending payout cancellation reason');
    await expect(
      release.getByLabel('1/10th Finder Reward Receipt Number'),
    ).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  test('records the Art. 720 cancellation and one-tenth reward on an owner claim', async ({
    page,
  }) => {
    const calls = [];
    await page.route('**/rest/v1/rpc/release_item_at_counter', (route) => {
      calls.push(route.request().postDataJSON());
      return route.fulfill({ contentType: 'application/json', body: 'null' });
    });
    await openCashItem(page);
    const release = page.getByRole('form', { name: 'Release item to claimant' });

    await release.getByLabel('Claimant name').fill('Maria Santos');
    await release.getByLabel('ID reference').fill('UBID-4921');
    await release.getByLabel('Released by').fill('Juan Dela Cruz');
    await release
      .getByLabel(
        'Claimant correctly stated the amount and the bills or coins',
      )
      .check();

    // The Art. 720 fields are required before the release can go out.
    await release.getByRole('button', { name: 'Confirm release' }).click();
    await expect(release).toContainText(
      'Enter the reason the pending finder payout is cancelled.',
    );
    expect(calls).toHaveLength(0);

    await release
      .getByLabel('Pending payout cancellation reason')
      .fill('Owner claimed before the finder collected.');
    await release.getByRole('button', { name: 'Confirm release' }).click();
    await expect(release).toContainText(
      'Enter the receipt number for the 1/10th finder reward.',
    );
    expect(calls).toHaveLength(0);

    await release
      .getByLabel('1/10th Finder Reward Receipt Number')
      .fill('OR-720-0007');
    await release.getByRole('button', { name: 'Confirm release' }).click();

    await expect.poll(() => calls.length).toBe(1);
    expect(calls[0]).toMatchObject({
      p_claimant_name: 'Maria Santos',
      p_cancel_reason: 'Owner claimed before the finder collected.',
      p_one_tenth_reward_receipt_no: 'OR-720-0007',
    });
    await expect(page.getByText('Released to Maria Santos')).toBeVisible();
    await expect(
      page.getByRole('form', { name: 'Release item to claimant' }),
    ).toHaveCount(0);

    // The release form that had focus is gone, so focus moves to the
    // confirmation instead of falling back to the page body.
    await expect(
      page.getByRole('status').filter({ hasText: 'Released to Maria Santos.' }),
    ).toBeFocused();
  });
});

test.describe('finder payout accessibility', () => {
  test.use({ signedInAs: 'office' });

  test('the payout panel and Art. 720 notice pass axe in both themes', async ({
    page,
  }) => {
    await openCashItem(page);

    const payoutPanel = page.getByRole('form', {
      name: 'Release cash reward to finder',
    });
    await expect(payoutPanel).toBeVisible();
    await expect(page.locator('.art-720-notice')).toBeVisible();

    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: theme });

      const results = await new AxeBuilder({ page })
        .withTags(WCAG_TAGS)
        .include('form[aria-label="Release cash reward to finder"]')
        .include('.art-720-notice')
        .analyze();

      const summary = results.violations.map(
        (violation) =>
          `${theme} ${violation.id}: ${violation.nodes
            .map((node) => node.target.join(' '))
            .join(', ')}`,
      );
      expect(summary).toEqual([]);
    }
  });
});
