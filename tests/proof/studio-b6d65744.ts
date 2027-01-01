import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import i18next from 'i18next';
import { JSDOM } from 'jsdom';
import React, { act, useMemo, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ts from 'typescript';
import { consensusDetailLabel } from '~/components/chat/consensus-detail-label';
import { PanelButton, PanelSectionTitle } from '~/components/project-ide/PanelPrimitives';
import {
  baseChatAstFr,
  baseChatAstEn,
  formatBaseChatAstNumber,
  formatBaseChatAstRelativeTime,
} from '~/lib/i18n/catalogs/base-chat-ast';
import { chatFr, chatEn } from '~/lib/i18n/catalogs/chat';

// Compile only the panel and its private helpers, without importing the application.
const source = readFileSync('app/components/chat/BaseChat.tsx', 'utf8');

function slice(start: string, end: string) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a);
  assert(a >= 0 && b > a);

  return source.slice(a, b);
}

const code = ts.transpileModule(
  [
    slice('function resolvedBaseChatLanguage(', 'function isProjectThemePreference('),
    slice('function timeAgo(', 'function formatBytes('),
    slice('const CONSENSUS_OUTCOME_LABEL:', 'function ProjectMonitoringPanel('),
  ].join('\n'),
  { fileName: 'studio.tsx', compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } },
).outputText;

const dom = new JSDOM('<main></main>');
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });

const host = document.querySelector('main')!;

const rows = ['ACCEPTED', 'REJECTED', 'PARTIAL', 'ABSTAINED'].map((outcome, i) => ({
  outcome,
  id: String(i),
  runId: 'demo' + i,
  agreementScore: [0, 1, 1.1, NaN][i],
  algorithm: 'QUORUM',
  roundCount: 1,
  durationMs: 1200,
  createdAt: '2025-01-01T00:00:00Z',
}));
const vote = {
  decision: 'inconclusive',
  type: 'file',
  claim: 'Delta',
  agreementRatio: 0.73,
  supporters: ['architect'],
  dissenters: ['frontend'],
  abstainers: ['qa'],
};

for (const lng of ['fr', 'en']) {
  test('Studio ' + lng, async () => {
    const fr = lng === 'fr';
    const i18n = i18next.createInstance();
    await i18n.init({
      lng,
      fallbackLng: false,
      keySeparator: false,
      interpolation: { prefix: '{', suffix: '}', escapeValue: false },
      resources: { [lng]: { translation: fr ? { ...chatFr, ...baseChatAstFr } : { ...chatEn, ...baseChatAstEn } } },
    });

    let failMemory = true,
      refreshes = 0,
      memoryCalls = 0;

    const calls: string[] = [];
    const unexpected: string[] = [];

    let reply: (value: unknown) => void = () => assert.fail('no pending vote');

    function fixture(url: string) {
      if (['/api/agent-memory?projectId=fake&limit=30', '/api/agent-memory/preferences?projectId=fake'].includes(url)) {
        memoryCalls++;
        return Promise.resolve({
          ok: !failMemory,
          json: async () => (url.includes('preferences') ? { preference: { enabled: true } } : { memories: [] }),
        });
      }

      if (/^\/api\/projects\/fake\/agent-consensus\/demo[0-3]$/.test(url)) {
        calls.push(url.split('/').pop()!);
        return new Promise((resolve) => {
          reply = resolve;
        });
      }

      unexpected.push(url);
      throw Error(url);
    }

    const deps = {
      React,
      useMemo,
      useCallback,
      useEffect,
      useState,
      PanelButton,
      PanelSectionTitle,
      formatBaseChatAstNumber,
      formatBaseChatAstRelativeTime,
      consensusDetailLabel,
      fetch: fixture,
      useTranslation: () => ({ i18n, t: i18n.t.bind(i18n) }),
      workbenchStore: {},
      useStore: () => ({}),
      useProjectChatBranches: () => ({ tree: [], conversations: [] }),
      AgentRepairHistory: () => null,
    };
    const panel = new Function(...Object.keys(deps), code + '\nreturn ProjectAgentStudioPanel;')(
      ...Object.values(deps),
    );

    const root = createRoot(host);

    const render = async (consensusRecords?: typeof rows, busy = false, projectId: string | undefined = 'fake') =>
      act(async () => {
        root.render(
          React.createElement(panel, {
            key: projectId,
            data: { patchProposals: [], repairEvents: [], consensusRecords },
            projectId: projectId || undefined,
            busy,
            reload: () => {
              refreshes++;
            },
          }),
        );
      });
    const has = (...terms: string[]) => {
      const text = host.textContent!;
      assert.doesNotMatch(text, /chat\.copy\.|baseChatAst\.|chat\.consensus\.|\{\w+\}/);

      for (const term of terms) {
        assert(text.includes(term), term + ' missing in ' + text);
      }
    };
    const button = (selector: string) => {
      const el = host.querySelector<HTMLButtonElement>(selector);
      assert(el && el.type === 'button');

      return el;
    };

    const row = (n: number) => button('[data-testid="consensus-row-demo' + n + '"]');

    const click = async (el: HTMLButtonElement) =>
      act(async () => {
        el.click();
      });
    const respond = async (record?: unknown) =>
      act(async () => {
        reply({ ok: !!record, status: 503, json: async () => ({ record }) });
      });

    try {
      await render();
      assert.equal(host.querySelectorAll('[role=alert]').length, 2);
      has(
        ...(fr
          ? ['Une partie de l’historique', 'Impossible de charger la mémoire', 'Réessayer', 'Actualiser', 'Inconnu']
          : ['Some history is unavailable', 'Agent memory could not be loaded', 'Retry', 'Refresh', 'Unknown']),
      );
      failMemory = false;
      await click(button('[role=alert] button'));
      assert.equal(memoryCalls, 4);
      assert.equal(refreshes, 0);
      await render([]);
      assert.equal(host.querySelectorAll('[role=alert]').length, 0);
      has(
        ...(fr
          ? ['Aucun consensus', 'Aucun souvenir', 'Aucune modification', 'Aucune branche']
          : ['No consensus', 'No agent memories', 'No AI changes', 'No archived conversation']),
      );

      const emptyChanges = host.querySelector('section p')?.textContent;
      assert.equal(
        emptyChanges,
        fr ? 'Aucune modification de l’IA n’est en attente d’examen.' : 'No AI changes are waiting for review.',
      );

      const toolbar = '.bolt-project-panel-toolbar button';
      await click(button(toolbar));
      assert.equal(refreshes, 1);
      assert.equal(memoryCalls, 6);
      await render([], true);
      assert(button(toolbar).disabled);
      assert.equal(button(toolbar).textContent, fr ? 'Actualisation en cours…' : 'Refreshing');
      await click(button(toolbar));
      assert.equal(refreshes, 1);
      await render(rows);

      for (const [i, label] of (fr
        ? ['Accepté', 'Rejeté', 'Partiel', 'Abstention']
        : ['Accepted', 'Rejected', 'Partial', 'Abstained']
      ).entries()) {
        assert(row(i).textContent?.includes(label));
        assert.equal(row(i).getAttribute('aria-expanded'), 'false');
        assert.equal(
          row(i).querySelector('.font-medium:nth-child(3)')?.textContent,
          i > 1 ? '—' : String(i * 100) + (fr ? ' % d’accord' : '% agreement'),
        );
      }
      await click(row(0));
      assert.equal(row(0).getAttribute('aria-expanded'), 'true');
      has(fr ? 'Chargement du vote…' : 'Loading the vote…');

      for (const bad of [
        undefined,
        { runId: 'demo1', claimVotes: [], conflicts: [] },
        { runId: 'demo0', claimVotes: [] },
      ]) {
        await respond(bad);
        has(fr ? 'Refermez cette ligne puis rouvrez-la pour réessayer.' : 'Close and reopen this row to retry.');

        const before = calls.length;
        await click(row(0));
        assert.equal(row(0).getAttribute('aria-expanded'), 'false');
        assert.equal(calls.length, before);
        await click(row(0));
        assert.equal(calls.length, before + 1);
      }
      await respond({
        runId: 'demo0',
        claimVotes: [vote],
        conflicts: [{ severity: 'high', type: 'verification-gap', description: 'Omega', involvedRoles: [] }],
        consolidated: { summary: 'Sigma' },
      });
      has(
        'Delta',
        'Omega',
        'Sigma',
        ...(fr
          ? [
              '1 proposition',
              'Non concluant',
              'Fichier',
              '73 % d’accord',
              'Pour',
              'Contre',
              'Abstention',
              'Élevée',
              'Vérification manquante',
            ]
          : [
              '1 claim',
              'Inconclusive',
              'File',
              '73% agreement',
              'For',
              'Against',
              'Abstentions',
              'High',
              'Verification gap',
            ]),
      );
      await click(row(1));
      assert.equal(row(0).getAttribute('aria-expanded'), 'false');
      assert(!host.textContent?.includes('Delta'));
      await respond({ runId: 'demo1', claimVotes: [], conflicts: [] });
      has(fr ? 'Aucune proposition soumise au vote.' : 'No individual claims were voted on.');
      await click(row(0));
      has('Delta');
      assert.deepEqual(calls, ['demo0', 'demo0', 'demo0', 'demo0', 'demo1']);
      await click(row(2));
      await respond({ runId: 'demo2', claimVotes: [vote, { ...vote, type: 'Mixte-01' }], conflicts: [] });
      has(fr ? '2 propositions' : '2 claims', 'Mixte-01');
      await render(rows, false, '');
      await click(row(3));

      const noProject = fr ? 'Aucun projet sélectionné.' : 'No project selected.';
      assert.equal(host.querySelector('section:last-child p')?.textContent, noProject);

      const memoryMetric = host.querySelector('article:last-child small')?.textContent;
      assert.equal(memoryMetric, noProject);
      assert.equal(memoryCalls, 6);
      assert.equal(row(3).parentElement?.querySelector('p')?.textContent, fr ? 'Inconnu' : 'Unknown');
      assert.equal(calls.length, 6);
      await render([]);
      assert.equal(memoryCalls, 8);
      assert(!host.textContent?.includes(noProject));
      has(fr ? 'Aucun souvenir' : 'No agent memories');
      assert.deepEqual(unexpected, []);
    } finally {
      await act(async () => root.unmount());
    }
  });
}
