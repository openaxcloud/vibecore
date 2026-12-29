import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PreviewLoadingOverlay, PreviewNotRunningState, PreviewSplashSequence } from './Preview';

/*
 * BUG-LOGS-JSON-001 — aucune carte de l'Aperçu n'affiche la ligne JSON brute de
 * l'agent. Mesuré en prod le 30/09 à 390 px : la carte de démarrage montrait
 * `{"level":"error","service":"workspace-agent","event":"preview.proxy.unreachable",…}`
 * alors que le volet « Journaux du serveur » était corrigé depuis le 06/09.
 *
 * Ce test REND les trois cartes : il juge ce que l'utilisateur lit, pas le
 * source.
 */

const BRUTE =
  '{"level":"error","service":"workspace-agent","event":"preview.proxy.unreachable","port":5173,"error":"fetch failed"}';

const ORDINAIRE = '    at Object.<anonymous> (/workspace/src/main.tsx:4:1)';
const logs = [BRUTE, ORDINAIRE];
const etapes = [{ id: 'dependencies' as const, label: 'Dépendances', description: 'npm install' }];

const texte = (html: string) =>
  html
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

describe('cartes de l’Aperçu — journaux à la demande', () => {
  it.each([
    [
      'préparation',
      <PreviewSplashSequence activeStep="dependencies" currentTask="…" isBusy progress={40} steps={etapes} />,
    ],
    ['démarrage', <PreviewLoadingOverlay activeStep="dependencies" currentTask="…" steps={etapes} />],
  ] as const)('carte « %s » : statut sans journal intégré', (_, carte) => {
    const html = renderToStaticMarkup(carte);

    expect(html).not.toContain('<pre');
    expect(html).toContain('…');
  });

  it('conserve les traces lisibles dans le dépannage avancé', () => {
    const html = texte(
      renderToStaticMarkup(<PreviewNotRunningState isRunning={false} logs={logs} onRun={() => undefined} />),
    );

    expect(html).toContain(ORDINAIRE);
    expect(html).not.toContain('{"level"');
    expect(html).toContain('preview.proxy.unreachable');
  });
});
