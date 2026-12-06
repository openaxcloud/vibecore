import type { Locator, Page } from '@playwright/test';

async function sample(page: Page, button: Locator) {
  const frame = page.locator('iframe[title="preview"]:visible');
  const frames = Math.min(99, await frame.count());
  let buttons: number | 'unknown' = 'unknown';
  let visible: boolean | 'unknown' = 'unknown';
  let enabled: boolean | 'unknown' = 'unknown';
  let inner = 'unknown';
  let outer = 'unknown';
  if (frames === 1) {
    buttons = Math.min(99, await button.count());
    if (buttons === 1) {
      visible = await button.isVisible();
      enabled = await button.isEnabled({ timeout: 500 });
      inner = await button.evaluate(
        (element) => {
          const rect = element.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          return !hit ? 'outside' : element.contains(hit) ? 'target' : 'other';
        },
        undefined,
        { timeout: 500 },
      );
      const box = await button.boundingBox({ timeout: 500 });
      if (box) {
        outer = await frame.evaluate(
          (element, { x, y }) => {
            const hit = document.elementFromPoint(x, y);
            return !hit ? 'outside' : hit === element ? 'target' : 'other';
          },
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          { timeout: 500 },
        );
      }
    }
  }
  return `frames=${frames} buttons=${buttons} visible=${visible} enabled=${enabled} inner=${inner} outer=${outer}`;
}

async function observe(page: Page, button: Locator, phase: 'before' | 'failed') {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const snapshot = await Promise.race([
      sample(page, button).catch(() => 'unavailable'),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve('unavailable'), 1000);
      }),
    ]);
    console.log(`ORBIT_SAVE ${phase} ${snapshot}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function clickOrbitSave(page: Page, button: Locator) {
  await observe(page, button, 'before');
  try {
    await button.click({ timeout: 5_000 });
  } catch (error) {
    await observe(page, button, 'failed');
    throw error;
  }
}
