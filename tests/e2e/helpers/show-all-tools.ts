import { expect, type Page } from '@playwright/test';

const groupedRoot = [
  ['agent', 'Agent', 'Agent'],
  ['preview', 'Preview', 'Aperçu'],
  ['files', 'Files', 'Fichiers'],
  ['run', 'Run', 'Exécuter'],
  ['group-code', 'Code', 'Code source'],
  ['group-runtime', 'Runtime', 'Exécution'],
  ['group-versions', 'Versions / Publishing', 'Versions / Publication'],
  ['group-data', 'Data / Configuration', 'Données / Configuration'],
  ['group-project', 'Project / Connections', 'Projet / Connexions'],
] as const;

export async function expectGroupedToolsRoot(page: Page) {
  const sheet = page.getByTestId('tools-sheet');
  const items = sheet.locator('[data-testid^="tool-item-"]');

  await expect(sheet.getByTestId('ide-tool-menu-mode')).toHaveAttribute('data-mode', 'grouped');
  await expect
    .poll(() => items.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid'))))
    .toEqual(groupedRoot.map(([id]) => `tool-item-${id}`));

  const lang = await page.locator('html').getAttribute('lang');

  expect(lang).toMatch(/^(en|fr)$/);

  const titles = groupedRoot.map(([, en, fr]) => (lang === 'fr' ? fr : en));

  await expect(items.locator('.bolt-mobile-more-item-copy > span')).toHaveText(titles);

  return titles;
}

// Inventory and label checks exercise the explicit flat view, including on reopen.
export async function showAllTools(page: Page) {
  const sheet = page.getByTestId('tools-sheet');
  const toggle = sheet.getByTestId('ide-tool-menu-mode');
  await expect(toggle).toBeVisible();

  if ((await toggle.getAttribute('data-mode')) === 'grouped') {
    await expectGroupedToolsRoot(page);
    await toggle.click();
  }

  await expect(toggle).toHaveAttribute('data-mode', 'all');
  await expect(sheet.locator('[data-testid^="tool-item-"]')).toHaveCount(33);
}
