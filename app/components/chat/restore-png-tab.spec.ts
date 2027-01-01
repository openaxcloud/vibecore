import { describe, expect, it } from 'vitest';
import { restoreMissingPngTab } from './restore-png-tab';

const missing = '/home/project/red.PNG';
const fallback = '/home/project/README.md';
const image = { id: 'image', panel: 'editor', filePath: missing, preview: true };
const preview = { id: 'preview', panel: 'preview', pinned: true };

describe('restored desktop PNG tab', () => {
  it('binds the active slot to the available document without mutating the restored tabs', () => {
    const tabs = [image, preview];
    const result = restoreMissingPngTab(tabs, image.id, missing, fallback);

    expect(result).toEqual({ tabs: [{ ...image, filePath: fallback }, preview], activeTabId: image.id });
    expect(image.filePath).toBe(missing);
    expect(result?.tabs[1]).toBe(preview);
  });

  it('activates an existing fallback once, keeping its pin and the other tabs', () => {
    const readme = { id: 'readme', panel: 'editor', filePath: fallback, pinned: true };

    expect(restoreMissingPngTab([readme, image, preview], image.id, missing, fallback)).toEqual({
      tabs: [readme, preview],
      activeTabId: readme.id,
    });
  });

  it('leaves a different selection, a resolved image and a pending text file alone', () => {
    expect(restoreMissingPngTab([image, preview], preview.id, missing, fallback)).toBeUndefined();
    expect(restoreMissingPngTab([image], image.id, missing, missing)).toBeUndefined();
    expect(restoreMissingPngTab([image], image.id, '/other/red.PNG', fallback)).toBeUndefined();

    const text = { ...image, filePath: '/src/index.ts' };

    expect(restoreMissingPngTab([text], text.id, text.filePath, fallback)).toBeUndefined();
  });
});
