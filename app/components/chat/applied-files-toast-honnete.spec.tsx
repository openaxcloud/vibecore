import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConstatDeGeneration } from '~/lib/runtime/generation-incomplete';

const { appliedFilesReceipt, showCoalescedAppliedToast } = await import('./AppliedFilesToast');
vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    revertAgentPatchProposal: vi.fn(),
    captureRuntimeScope: () => () => true,
    agentPatchProposals: { get: () => ({}) },
  },
}));

const { scheduleAppliedFilesToast } = await import('./schedule-applied-files-toast');
const { constatDeGenerationStore } = await import('~/lib/stores/constat-de-generation');

const { workbenchStore } = await import('~/lib/stores/workbench');

const CASSE: ConstatDeGeneration = {
  tronquee: true,
  entreesManquantes: ['src/main.tsx'],
  aucunFichier: false,
};
const SAIN: ConstatDeGeneration = {
  tronquee: false,
  entreesManquantes: [],
  aucunFichier: false,
};

describe('le constat et le retour arrière restent accessibles dans le diagnostic', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    constatDeGenerationStore.set(undefined);
  });
  afterEach(() => {
    appliedFilesReceipt.get()?.onDismissAll();
    vi.useRealTimers();
  });

  it.each([SAIN, CASSE, undefined])('conserve le constat même après quatre secondes (%j)', (constat) => {
    showCoalescedAppliedToast(['src/App.tsx'], { onUndoAll: vi.fn() }, constat);
    vi.advanceTimersByTime(5000);
    expect(appliedFilesReceipt.get()).toMatchObject({ files: ['src/App.tsx'], constat });
  });

  it('lit le constat au flush et conserve les identités initiale et reprise pour Undo', async () => {
    scheduleAppliedFilesToast('initial.ts', 'initial');
    scheduleAppliedFilesToast('retry.ts', 'retry');
    scheduleAppliedFilesToast('retry.ts', 'retry');
    expect(appliedFilesReceipt.get()).toBeUndefined();
    constatDeGenerationStore.set(CASSE);
    vi.advanceTimersByTime(80);
    expect(appliedFilesReceipt.get()?.constat).toEqual(CASSE);
    appliedFilesReceipt.get()!.onUndoAll();
    await vi.runAllTimersAsync();
    expect(vi.mocked(workbenchStore.revertAgentPatchProposal).mock.calls).toEqual([['initial'], ['retry']]);
  });
});

describe('le relais entre le calcul du constat et son affichage existe vraiment', () => {
  const RACINE = join(__dirname, '..', '..', '..');

  const SOURCE_HOOK = readFileSync(join(RACINE, 'app/lib/hooks/useMessageParser.ts'), 'utf8');
  const SOURCE_BASE = readFileSync(join(RACINE, 'app/components/chat/BaseChat.tsx'), 'utf8');
  const SOURCE_SCHEDULER = readFileSync(join(RACINE, 'app/components/chat/schedule-applied-files-toast.ts'), 'utf8');

  function appelsAuBandeau(source: string) {
    const fichier = ts.createSourceFile('caller.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

    const appels: ts.CallExpression[] = [];

    const visiter = (node: ts.Node) => {
      if (ts.isCallExpression(node) && node.expression.getText(fichier) === 'showCoalescedAppliedToast') {
        appels.push(node);
      }

      ts.forEachChild(node, visiter);
    };
    visiter(fichier);

    return appels.map((appel) => appel.arguments.map((argument) => argument.getText(fichier)));
  }

  it('témoin positif : le parseur, le chat et son relais sont bien raccordés', () => {
    expect(SOURCE_HOOK.includes('fermetureDeSecours')).toBe(true);
    expect(SOURCE_BASE).toContain('scheduleAppliedFilesToast(filePath, proposalId)');
    expect(SOURCE_BASE).toContain("if (result === 'accepted')");
    expect(appelsAuBandeau(SOURCE_SCHEDULER)).toHaveLength(1);
  });

  it('le hook PUBLIE le constat qu’il vient de calculer', () => {
    expect(SOURCE_HOOK.includes('constatDeGenerationStore.set(constat);')).toBe(true);
  });

  it('le hook REMET À ZÉRO à l’ouverture d’un artefact : pas de constat périmé', () => {
    /*
     * Sans cette remise à zéro, une génération tronquée teindrait le bandeau du
     * tour SUIVANT, qui s'est peut-être très bien passé. Un faux négatif est un
     * mensonge dans l'autre sens et coûte autant.
     */
    expect(SOURCE_HOOK.includes('constatDeGenerationStore.set(undefined);')).toBe(true);

    const ouverture = SOURCE_HOOK.split('onArtifactOpen: (data) => {')[1] ?? '';
    expect(ouverture.length).toBeGreaterThan(50);
    expect(ouverture.slice(0, 800).includes('constatDeGenerationStore.set(undefined);')).toBe(true);
  });

  it('le bandeau LIT le constat au moment de l’afficher', () => {
    expect(appelsAuBandeau(SOURCE_SCHEDULER)[0][2]).toBe('constatDeGenerationStore.get()');
  });

  /*
   * BUG-AGENT-TOAST-HONNETE-001 — cette garde-ci ne visait qu'UN appelant, et
   * c'est par l'autre que le défaut passait. `app/utils/toast-batcher.ts`
   * peignait le même bandeau SANS le constat : coche verte et « les patchs ont
   * bien été appliqués » sur une génération sans point d'entrée.
   *
   * On vise donc la RÈGLE (règle 7) : TOUT appelant de production passe le
   * constat. Un troisième point d'entrée rougira ici avant d'atteindre l'écran.
   */
  const FICHIERS_DE_PRODUCTION = [
    'app/components/chat/schedule-applied-files-toast.ts',
    'app/utils/toast-batcher.ts',
  ] as const;

  it('témoin positif : la recherche des appelants trouve bien les fichiers attendus (règle 14)', () => {
    for (const chemin of FICHIERS_DE_PRODUCTION) {
      expect(readFileSync(join(RACINE, chemin), 'utf8')).toContain('showCoalescedAppliedToast(');
    }
  });

  it.each(FICHIERS_DE_PRODUCTION)('%s passe le constat au bandeau', (chemin) => {
    const source = readFileSync(join(RACINE, chemin), 'utf8');
    const appels = appelsAuBandeau(source);
    expect(appels.length, 'appel introuvable — la garde ne mesure rien').toBeGreaterThan(0);

    for (const argumentsDeLAppel of appels) {
      expect(argumentsDeLAppel[2]).toBe('constatDeGenerationStore.get()');
    }
  });

  it('aucun appelant de production n’a été oublié dans la liste ci-dessus', () => {
    /*
     * La liste est écrite à la main ; ce cas la confronte au dépôt. Sans lui,
     * ajouter un appelant sans l'inscrire ici rendrait la garde muette — la
     * façon la plus courante de faire mentir un test de câblage.
     */
    const sortie = execFileSync(
      'grep',
      ['-rl', '--include=*.ts', '--include=*.tsx', 'showCoalescedAppliedToast(', 'app'],
      { cwd: RACINE, encoding: 'utf8' },
    );

    const appelants = sortie
      .split('\n')
      .filter(Boolean)
      .filter((chemin) => !chemin.includes('.spec.'))
      .filter((chemin) => !chemin.endsWith('AppliedFilesToast.tsx'))
      .sort();

    expect(appelants).toEqual([...FICHIERS_DE_PRODUCTION].sort());
  });

  it('le chat initial et la reprise de la file utilisent le même relais différé', () => {
    const sortie = execFileSync(
      'grep',
      ['-rl', '--include=*.ts', '--include=*.tsx', 'scheduleAppliedFilesToast(', 'app'],
      { cwd: RACINE, encoding: 'utf8' },
    );
    const appelants = sortie
      .split('\n')
      .filter(Boolean)
      .filter((chemin) => !chemin.includes('.spec.'))
      .filter((chemin) => !chemin.endsWith('schedule-applied-files-toast.ts'))
      .sort();
    expect(appelants).toEqual(['app/components/chat/AgentPatchReviewQueue.tsx', 'app/components/chat/BaseChat.tsx']);
  });
});
