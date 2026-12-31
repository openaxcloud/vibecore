import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { idePanelsEn, idePanelsFr } from '~/lib/i18n/catalogs/ide-panels';
import { PreviewLoadingOverlay, PreviewSplashSequence, resolvePreviewBootProgress } from './Preview';

let catalog: Record<string, string> = idePanelsEn;

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => catalog[key] ?? key }),
}));

const input = {
  workspaceReady: true,
  previewsLength: 0,
  isStartingPreview: true,
  isRefreshingPorts: false,
  previewRunFailed: false,
};

describe.each<[string, Record<string, string>, string]>([
  ['fr', idePanelsFr, 'Préparation de l’aperçu…'],
  ['en', idePanelsEn, 'Preparing preview…'],
])('Preview startup %s', (_language, messages, preparing) => {
  function render(state: ReturnType<typeof resolvePreviewBootProgress>, bloque = false) {
    catalog = messages;

    const props = {
      ...state,
      bloque,
      currentTask: 'npm run dev',
      logs: ['diagnostic-127'],
      steps: [
        { id: 'build' as const, label: messages['idePanels.preview.bootBuild'], description: '' },
        { id: 'ready' as const, label: messages['idePanels.preview.bootReady'], description: '' },
      ],
    };

    return [
      renderToStaticMarkup(<PreviewSplashSequence {...props} isBusy />),
      renderToStaticMarkup(<PreviewLoadingOverlay {...props} />),
    ];
  }

  it('shows indeterminate preparation before the command is confirmed', () => {
    for (const previewStatus of [undefined, 'npm run dev', 'running']) {
      const state = resolvePreviewBootProgress({ ...input, previewStatus });

      expect(state.progress).toBeNull();

      for (const html of render(state)) {
        expect(html).toContain(preparing);
        expect(html).not.toContain(messages['idePanels.preview.bootBuild']);
        expect(html).not.toContain('aria-valuenow');
        expect(html).not.toContain('npm run dev');
        expect(html).toContain('diagnostic-127');
      }
    }
  });

  it('preserves stalled warnings and confirmed readiness', () => {
    for (const html of render(resolvePreviewBootProgress(input), true)) {
      expect(html).toContain(messages['idePanels.preview.stalledBody']);
      expect(html).not.toContain('animate-spin');
    }

    for (const html of render(resolvePreviewBootProgress({ ...input, previewsLength: 1, upstreamNotReady: false }))) {
      expect(html).toContain(messages['idePanels.preview.bootReady']);
      expect(html).toContain('aria-valuenow="100"');
      expect(html).not.toContain(preparing);
    }
  });
});
