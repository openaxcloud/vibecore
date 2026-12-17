import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';

export async function copyMainPublication(page: Page, expectedUrl: string) {
  const link = page.getByTestId('publication').locator('a.bolt-publication-voir');
  await expect(link).toHaveAttribute('href', expectedUrl);
  const button = link.locator('xpath=following-sibling::*[1]').getByRole('button', { name: 'Copy URL', exact: true });
  const sentinel = randomUUID();
  await page.evaluate((value) => navigator.clipboard.writeText(value), sentinel);
  await button.click();
  let copied: string = sentinel;
  await expect
    .poll(async () => {
      copied = await page.evaluate(() => navigator.clipboard.readText());
      return copied !== sentinel;
    })
    .toBe(true);
  expect(copied, 'Main publication Copy must write the new deployment URL').toBe(expectedUrl);
  return copied;
}
