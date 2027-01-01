/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { EditorHistoryOverlay } from './EditorHistoryOverlay';
import { fileHistoryStore as store } from '~/lib/stores/fileHistory';

const fixture = vi.hoisted(() => ({ language: 'en' }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: fixture }) }));
vi.mock('~/lib/stores/workbench', () => ({ workbenchStore: {} }));
vi.mock('~/lib/stores/fileHistory', async () => {
  const { atom } = await import('nanostores');
  const activeFilePath = atom('');
  const status = atom('idle');
  return {
    fileHistoryStore: {
      activeFilePath,
      status,
      versions: atom([]),
      open(path: string) {
        activeFilePath.set(path);
        status.set('loading');
      },
    },
  };
});

function showVersions(...contents: string[]) {
  const filePath = store.activeFilePath.get() ?? '';
  act(() => {
    store.versions.set(
      contents.map((content, i) => ({
        id: `demo:${filePath}:${i + 1}`,
        projectId: 'demo',
        filePath,
        seq: i + 1,
        content,
        source: 'save' as const,
        createdAt: 1700000000000 + i,
      })),
    );
    store.status.set('ready');
  });
}

afterEach(() => {
  cleanup();
  store.versions.set([]);
  store.status.set('idle');
  store.activeFilePath.set(undefined);
});

it.each([
  { language: 'fr', compare: false },
  { language: 'en', compare: false },
  { language: 'fr', compare: true },
  { language: 'en', compare: true },
])('never renders stale history ($language, compare=$compare)', ({ language, compare }) => {
  fixture.language = language;
  const frames: string[] = [];
  const record = () => {
    const panel = screen.queryByTestId('file-history-panel');
    if (panel) frames.push(panel.textContent ?? '');
  };
  const view = (filePath: string) => (
    <Profiler id="history" onRender={record}>
      <EditorHistoryOverlay filePath={filePath} content="draft" />
    </Profiler>
  );
  const open = () => fireEvent.click(screen.getByTestId('file-history-open'));
  const ui = render(view('a.txt'));
  open();
  showVersions('alpha', 'beta');
  if (compare) {
    fireEvent.keyDown(screen.getByTestId('file-history-panel'), { key: 'ArrowLeft' });
    fireEvent.click(screen.getByTestId('file-history-compare'));
    expect(screen.getByTestId('file-history-diff').textContent).toContain('alpha');
  } else {
    expect(screen.getByTestId('file-history-viewport').textContent).toBe('beta');
  }

  frames.length = 0;
  ui.rerender(view('b.txt'));
  expect(screen.queryByTestId('file-history-panel')).toBeNull();
  open();
  screen.getByTestId('file-history-loading');
  expect(screen.getByTestId('file-history-panel').getAttribute('aria-label')).toBe(
    language === 'fr' ? 'Historique du fichier b.txt' : 'File history for b.txt',
  );
  showVersions('gamma');
  expect(screen.getByTestId('file-history-viewport').textContent).toBe('gamma');
  expect(frames.some((frame) => frame.includes('b.txt') && frame.includes('gamma'))).toBe(true);
  expect(frames.filter((frame) => frame.includes('b.txt') && /alpha|beta/.test(frame))).toEqual([]);
});
