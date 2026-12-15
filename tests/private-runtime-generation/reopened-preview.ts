import { expect, type FrameLocator, type Page } from '@playwright/test';

export async function checkReopenedPreview(
  page: Page, frame: FrameLocator,
  expected: { editor: URL; workspace: string; button: string; before: string; a: string; b: string },
) {
  const scope = async () => {
    await expect(page).toHaveURL(url => url.origin === expected.editor.origin && url.pathname === expected.editor.pathname);
    await expect(page.locator('.bolt-project-statusbar-workspace')).toHaveAttribute('data-workspace-id', expected.workspace);
  };

  await scope();
  await expect(frame.getByText(expected.before, { exact: true })).toBeVisible();
  await expect(frame.getByText(expected.b, { exact: true })).toHaveCount(0);
  await frame.getByRole('button', { name: expected.button, exact: true }).click();
  await expect(frame.getByText(expected.b, { exact: true }), 'saved B in the reopened preview').toBeVisible();
  await expect(frame.getByText(expected.a, { exact: true }), 'stale A remains in the reopened preview').toHaveCount(0);
  await scope();
}
