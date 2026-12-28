import { expect, type Page } from '@playwright/test';

// Inventory and label checks exercise the explicit flat view, including on reopen.
export async function showAllTools(page: Page) {
  const sheet = page.getByTestId('tools-sheet');
  const toggle = sheet.getByTestId('ide-tool-menu-mode');
  await expect(toggle).toBeVisible();

  if ((await toggle.getAttribute('data-mode')) === 'grouped') {
    await expect(sheet.locator('[data-testid^="tool-item-"]')).toHaveCount(11);
    await toggle.click();
  }

  await expect(toggle).toHaveAttribute('data-mode', 'all');
  await expect(sheet.locator('[data-testid^="tool-item-"]')).toHaveCount(33);
}
