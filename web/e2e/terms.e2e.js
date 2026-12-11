import AxeBuilder from '@axe-core/playwright';
import { test, expect, openRoute } from './fixtures.js';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

test('shows the terms, their version and the last-updated date', async ({
  page,
}) => {
  await openRoute(page, '/terms');

  const heading = page.getByRole('heading', {
    name: 'Terms and handling rules',
  });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();
  await expect(page.getByText(/Version 2026-12-08/)).toBeVisible();
  await expect(page.getByText(/Last updated 8 December 2026/)).toBeVisible();

  for (const section of [
    'What we collect',
    'Who can see it',
    'How long we keep it',
    'Cash',
    'How items are handled and released',
    'If these terms change',
  ]) {
    await expect(page.getByRole('heading', { name: section })).toBeVisible();
  }

  await expect(page.getByText(/private verification notes/i)).toBeVisible();
  await expect(page.getByText(/office that receives it/i)).toBeVisible();
  await expect(
    page.getByText(/name of the staff member who received or released/i),
  ).toBeVisible();
  await expect(page.getByText(/category and photos/i)).toBeVisible();

  await expect(page.getByText(/30 days/)).toBeVisible();
  await expect(page.getByText(/90 days/)).toBeVisible();
  await expect(
    page.getByText(/Office Circular D_SEC No\. 05/),
  ).toBeVisible();
  await expect(
    page.getByText(/donated, recycled or disposed of/i).first(),
  ).toBeVisible();

  await expect(page.getByText(/no minimum cash amount/i)).toBeVisible();
  await expect(page.getByText(/₱1,000 or more/)).toBeVisible();
  await expect(page.getByText(/Civil Code, Art\. 719/)).toBeVisible();
  await expect(page.getByText(/one-tenth \(1\/10\)/)).toBeVisible();
  await expect(page.getByText(/Civil Code, Art\. 720/)).toBeVisible();
  await expect(page.getByText(/₱500/)).toHaveCount(0);
});

test('passes axe and links to the office directory', async ({ page }) => {
  await openRoute(page, '/terms');

  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations.map((violation) => violation.id)).toEqual([]);

  await page.getByRole('link', { name: 'office directory' }).click();
  await expect(page).toHaveURL(/\/offices$/);
  await expect(
    page.getByRole('heading', { name: 'Drop-off offices' }),
  ).toBeVisible();
});
