/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { JSONValue } from 'ai';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const toastMocks = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock('react-toastify', () => ({ toast: toastMocks }));
vi.mock('./MessagePatchReview', () => ({ MessagePatchReview: () => null }));
vi.mock('./PlanChecklist', () => ({ PlanChecklistView: () => null }));
vi.mock('./ToolInvocations', () => ({ ToolInvocations: () => null }));
vi.mock('./connector-cards/ConnectionFailedNote', () => ({ ConnectionFailedNote: () => null }));
vi.mock('./connector-cards/ConnectionRequestCard', () => ({ ConnectionRequestCard: () => null }));
vi.mock('./connector-cards/ConnectionResolvedNote', () => ({ ConnectionResolvedNote: () => null }));
vi.mock('./connector-cards/ReconnectionRequiredBanner', () => ({ ReconnectionRequiredBanner: () => null }));
vi.mock('./connector-cards/SecretRequestCard', () => ({ SecretRequestCard: () => null }));
vi.mock('~/components/ui/Popover', () => ({
  default: ({ trigger, children }: { trigger: ReactNode; children: ReactNode }) => (
    <div>
      {trigger}
      {children}
    </div>
  ),
}));
vi.mock('~/components/ui/Tooltip', () => ({
  default: ({ tooltip, children }: { tooltip: ReactNode; children: ReactNode }) => (
    <div data-tooltip={String(tooltip)}>{children}</div>
  ),
}));
vi.mock('~/lib/persistence/useChatHistory', async () => {
  const { atom } = await import('nanostores');

  return { chatId: atom<string | undefined>(undefined) };
});
vi.mock('~/lib/stores/streaming', async () => {
  const { atom } = await import('nanostores');

  return { streamingState: atom(false) };
});
vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    currentView: { get: () => 'code', set: vi.fn() },
    setSelectedFile: vi.fn(),
  },
}));
vi.mock('~/utils/logger', () => ({
  createScopedLogger: () => ({ warn: vi.fn(), trace: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('~/utils/constants', () => ({
  WORK_DIR: '/workspace',
  MODEL_REGEX: /^\[Model: (.*?)\]\n\n/,
  PROVIDER_REGEX: /\[Provider: (.*?)\]\n\n/,
}));

vi.mock('./Artifact', () => ({
  Artifact: () => <div data-testid="parsed-artifact" />,
  openArtifactInWorkbench: vi.fn(),
}));
import { AgentPatchReviewQueue } from './AgentPatchReviewQueue';

import { AssistantMessage, type AssistantMessageProps } from './AssistantMessage';
import { Messages } from './Messages.client';
import { PatchEvidenceProvider, PatchEvidenceTarget } from './PatchEvidence';
import { refusedReplyIds, replyWriteIssues } from './project-reply';
import { createI18nInstance } from '~/lib/i18n/runtime';
import { createStreamTerminal } from '~/lib/runtime/stream-terminal';
import type { AgentPatchProposal } from '~/lib/stores/workbench';

vi.mock('./schedule-applied-files-toast', () => ({ scheduleAppliedFilesToast: vi.fn() }));

const rawFile =
  '<boltArtifact id="aster" title="Site Aster"><boltAction type="file" filePath="src/App.tsx">import React from "react";\n' +
  '<main>Aster synthetic portfolio</main>\n'.repeat(35);

const completeFile = rawFile + '</boltAction></boltArtifact>';

const terminalError: JSONValue = {
  type: 'streamTerminal',
  status: 'error',
  finishReason: 'error',
  reason: 'provider-error',
  segments: 1,
  fileActions: 1,
  openActions: 0,
  openArtifacts: 0,
};

function view(props: Partial<AssistantMessageProps> = {}, language: 'fr' | 'en' = 'fr') {
  return (
    <MemoryRouter>
      <I18nextProvider i18n={createI18nInstance(language)}>
        <AssistantMessage
          content=""
          parts={undefined}
          messageId="aster"
          addToolResult={() => undefined}
          isStreaming={false}
          {...props}
        />
      </I18nextProvider>
    </MemoryRouter>
  );
}
afterEach(cleanup);
describe('assistant readable conversation with real Markdown (synthetic Aster fixtures)', () => {
  it('keeps public text visible when reopening historical SDK reasoning parts', () => {
    const { container } = render(
      view({
        parts: [
          { type: 'reasoning', reasoning: 'SYNTHETIC_PRIVATE', details: [] },
          { type: 'text', text: 'Public reply' },
        ],
      }),
    );
    expect(container.textContent).toContain('Public reply');
    expect(container.textContent).not.toContain('SYNTHETIC_PRIVATE');
  });

  it.each([true, false])('separates prose and escaped raw file source, parts-only=%s', (partsOnly) => {
    const body =
      'Je prépare votre site Aster.\n\n' + completeFile + '\n\nLe formulaire nécessite encore une vérification.';

    const { container } = render(view(partsOnly ? { parts: [{ type: 'text', text: body }] } : { content: body }));
    const details = screen.getByTestId('agent-technical-details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(container.querySelectorAll('details[data-testid="agent-technical-details"]')).toHaveLength(1);
    expect(screen.getByText('Je prépare votre site Aster.').closest('details')).toBeNull();
    expect(screen.getByText('Le formulaire nécessite encore une vérification.').closest('details')).toBeNull();
    expect(details.textContent).toContain('<main>Aster synthetic portfolio</main>');
    expect(container.querySelector('boltartifact')).toBeNull();
    expect(container.querySelector('main')).toBeNull();
    fireEvent.click(details.querySelector('summary')!);
    expect(details.open).toBe(true);
  });
  it('keeps technical disclosure closed through chunks and keeps the chosen open state until message identity changes', () => {
    const { rerender } = render(view({ content: rawFile.slice(0, 70), isStreaming: true }));

    let details = screen.getByTestId('agent-technical-details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    rerender(view({ content: rawFile, isStreaming: true }));
    expect(screen.getByTestId('agent-technical-details')).toBe(details);
    expect(details.open).toBe(false);
    fireEvent.click(details.querySelector('summary')!);
    rerender(view({ content: completeFile, isStreaming: false }));
    expect(details.open).toBe(true);
    rerender(view({ messageId: 'different', content: completeFile }));
    details = screen.getByTestId('agent-technical-details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
  });
  it('shows an error-only terminal message outside its technical details', () => {
    render(view({ annotations: [terminalError] }));
    expect(screen.getByTestId('agent-stream-terminal').closest('details')).toBeNull();
    expect(screen.getByTestId('agent-stream-terminal').textContent).toContain('erreur');
  });
  it('shows unconfirmed truncated historical activity outside its collapsed details', () => {
    render(view({ content: rawFile }));
    expect(screen.getByTestId('agent-attention').closest('details')).toBeNull();
    expect((screen.getByTestId('agent-technical-details') as HTMLDetailsElement).open).toBe(false);
  });
  it('never reintroduces raw parts when the parser intentionally produced empty prose', () => {
    const { container } = render(
      view({ content: '', contentIsParsed: true, parts: [{ type: 'text', text: rawFile }], isStreaming: true }),
    );
    expect(container.textContent).not.toContain('import React');
  });
  it.each(['discuss', 'no-files'] as const)('preserves explicitly requested fenced code in %s', async (mode) => {
    const { container } = render(
      view({
        content: 'src/Example.tsx:\n\n```tsx\nexport const example = 42;\n```',
        chatMode: mode === 'discuss' ? 'discuss' : 'build',
        annotations: mode === 'no-files' ? [{ type: 'consigneSansFichier' }] : undefined,
      }),
    );
    await waitFor(() => expect(container.textContent).toContain('export const example = 42;'));
    expect(container.querySelector('pre')?.closest('details')).toBeNull();
  });
  it('folds the full build-mode code payload without a filename and preserves surrounding prose', () => {
    const code = 'import React from "react";\n' + 'const item = "aster";\n'.repeat(40);
    render(
      view({
        content: 'Voici les changements proposés.\n\n```tsx\n' + code + '```\n\nJe dois encore vérifier le résultat.',
        chatMode: 'build',
      }),
    );

    const details = screen.getByTestId('agent-technical-details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain(code.trim());
    expect(screen.getByText('Je dois encore vérifier le résultat.').closest('details')).toBeNull();
  });
  it.each(['fr', 'en'] as const)('keeps partial specialist updates provisional (%s)', (locale) => {
    const message: Partial<AssistantMessageProps> = {
      content: 'Aulne',
      annotations: [
        { type: 'agentLaneStream', kind: 'start', roleId: 'architect', title: 'Architect' },
        { type: 'agentLaneStream', kind: 'start', roleId: 'frontend', title: 'Frontend' },
        { type: 'agentLaneStream', kind: 'done', roleId: 'frontend', status: 'partial', summary: 'Silex' },
      ],
    };

    const { rerender } = render(view({ ...message, isStreaming: true }, locale));
    const details = screen.getByTestId('agent-technical-details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(screen.queryByTestId('agent-attention')).toBeNull();
    expect(screen.getByTestId('agent-active-issue').closest('details')).toBeNull();
    expect(screen.getByTestId('agent-lane-architect').querySelector('details')).toBeNull();
    expect(screen.getByTestId('agent-lane-frontend').getAttribute('data-state')).toBe('partial');
    expect(screen.getByTestId('agent-write-evidence').textContent).not.toMatch(/QA/);
    rerender(view({ ...message, isStreaming: false }, locale));
    expect(screen.getByTestId('agent-attention').closest('details')).toBeNull();
    expect(screen.getByTestId('agent-lane-frontend').textContent).toContain('Silex');
  });
  it('groups agent progress in one closed disclosure while keeping a failed activity visible', () => {
    render(
      view({
        content: 'Je prépare votre site.',
        annotations: [
          { type: 'agentPlan', tasks: [{ roleId: 'backend', title: 'Préparer les données' }], needsApproval: false },
          { type: 'agentLaneStream', kind: 'start', roleId: 'backend', title: 'Données' },
          { type: 'agentLaneStream', kind: 'done', roleId: 'backend', status: 'failed', summary: 'La tâche a échoué.' },
        ],
      }),
    );

    const details = screen.getByTestId('agent-technical-details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(screen.getByTestId('agent-lanes-panel').closest('details')).toBe(details);
    expect(screen.getByTestId('agent-attention').closest('details')).toBeNull();
  });
  it('renders unparsed historical JSX literally rather than interpreting it as HTML', () => {
    const source = 'Exemple : <section data-aster="raw">Texte historique</section>';
    const { container } = render(view({ parts: [{ type: 'text', text: source }] }));
    expect(container.querySelector('[data-aster]')).toBeNull();
    expect(container.textContent).toContain(source);
  });
  it('keeps an explicitly requested parser-placeholder example as code even with parsed content', async () => {
    const source = '<div class="__boltArtifact__" data-message-id="sample" data-artifact-id="sample"></div>';

    const { container } = render(
      view({
        content: '```html\n' + source + '\n```',
        contentIsParsed: true,
        chatMode: 'build',
        annotations: [{ type: 'consigneSansFichier' }],
      }),
    );
    await waitFor(() => expect(container.textContent).toContain(source));
    expect(screen.queryByTestId('parsed-artifact')).toBeNull();
    expect(container.querySelector('pre')?.closest('details')).toBeNull();
  });
  it('keeps required plan approval visible and functional outside technical details', () => {
    const listener = vi.fn();
    window.addEventListener('vibecore:plan-approved', listener);

    try {
      render(
        view({
          annotations: [
            { type: 'agentPlan', tasks: [{ roleId: 'backend', title: 'Préparer les données' }], needsApproval: true },
          ],
        }),
      );

      const approve = screen.getByRole('button', { name: 'Approuver et créer' });
      expect(approve.closest('details')).toBeNull();
      fireEvent.click(approve);
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener('vibecore:plan-approved', listener);
    }
  });
});

describe('original technical source survives the display projection', () => {
  const projected =
    'Prose conservée. <div class="__boltArtifact__" data-message-id="history" data-artifact-id="history-0"></div>';
  it('warns through the real Messages relay without rendering raw source twice', () => {
    const { container } = render(
      <MemoryRouter>
        <I18nextProvider i18n={createI18nInstance('fr')}>
          <Messages
            messages={[
              {
                id: 'history',
                role: 'assistant',
                content: projected,
                contentIsParsed: true,
                originalSource: 'Prose conservée. ' + rawFile,
              },
            ]}
            chatMode="build"
            addToolResult={() => undefined}
          />
        </I18nextProvider>
      </MemoryRouter>,
    );

    const note = screen.getByTestId('agent-attention');
    expect(note.textContent).toBe('Le contenu technique reçu est incomplet. Vérifiez les changements.');
    expect(note.closest('details')).toBeNull();
    expect(container.textContent?.match(/Prose conservée/g)).toHaveLength(1);
    expect(container.textContent).not.toContain('import React');
    expect(container.textContent).not.toContain('fournisseur');
  });
  it.each(['complete', 'streaming', 'no-files'] as const)('does not infer a failure for %s', (kind) => {
    render(
      view({
        content: projected,
        contentIsParsed: true,
        originalSource: kind === 'complete' ? completeFile : kind === 'no-files' ? '```tsx\nconst example=1;' : rawFile,
        isStreaming: kind === 'streaming',
        chatMode: 'build',
        annotations: kind === 'no-files' ? [{ type: 'consigneSansFichier' }] : undefined,
      }),
    );
    expect(screen.queryByTestId('agent-attention')).toBeNull();
  });
  it('does not duplicate the existing explicit terminal error', () => {
    render(
      view({
        content: projected,
        contentIsParsed: true,
        originalSource: rawFile,
        chatMode: 'build',
        annotations: [terminalError],
      }),
    );
    expect(screen.queryByTestId('agent-attention')).toBeNull();
    expect(screen.getAllByTestId('agent-stream-terminal')).toHaveLength(1);
  });
});

describe('simple project conversation', () => {
  it('explains a proposal without claiming verification and keeps recovery visible', () => {
    const props = { content: completeFile, chatMode: 'build' as const, projectIdeMode: true };
    const result = render(view(props));
    const status = screen.getByTestId('project-activity');
    expect(status.textContent).toContain('Aperçu non vérifié');
    expect(status.textContent).not.toMatch(/tsx|npm|App|React/);
    expect(screen.getByTestId('agent-technical-details').hasAttribute('open')).toBe(false);
    result.rerender(view({ ...props, annotations: [terminalError] }));
    expect(screen.queryByTestId('project-activity')).toBeNull();
    expect(screen.getByTestId('agent-stream-terminal').closest('details')).toBeNull();
  });
  it('keeps the user-facing next step but moves a standalone command claim to details', () => {
    const body =
      'Choisissez une photo pour le menu.\n\n' + completeFile + '\n\nVérifié avec `npm run test -- contact`.';
    render(view({ content: body, chatMode: 'build', projectIdeMode: true }));
    expect(screen.getByText('Choisissez une photo pour le menu.').closest('details')).toBeNull();
    expect(screen.getByTestId('agent-technical-details').textContent).toContain('npm run test');
  });
});

describe('project reply with a contradictory verdict', () => {
  it.each(['error', 'incomplete'] as const)('keeps model claims secondary for a terminal %s', (status) => {
    const claim = 'Tout est prêt et publié.';
    const props = { content: claim + '\n\n' + completeFile, chatMode: 'build' as const, projectIdeMode: true };
    const { rerender } = render(view({ ...props, annotations: [{ ...terminalError, status }] }));
    const details = screen.getByTestId('agent-technical-details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(screen.getByText(claim).closest('details')).toBe(details);
    expect(screen.getAllByTestId('agent-stream-terminal')).toHaveLength(1);
    expect(screen.getByTestId('agent-stream-terminal').closest('details')).toBeNull();
    expect(screen.queryByTestId('agent-attention')).toBeNull();
    rerender(view({ ...props, content: 'Choisissez une couleur.' }));
    expect(screen.getByText('Choisissez une couleur.').closest('details')).toBeNull();
  });
});

it('keeps a failed step visible even when the stream finished and the model claims success', () => {
  const claim = 'Tout est publié.';
  render(
    view({
      content: claim,
      projectIdeMode: true,
      chatMode: 'build',
      annotations: [
        { ...terminalError, status: 'complete', finishReason: 'stop', reason: 'finished' },
        { type: 'agentLaneStream', kind: 'start', roleId: 'backend', title: 'Données' },
        { type: 'agentLaneStream', kind: 'done', roleId: 'backend', status: 'failed' },
      ],
    }),
  );
  expect(screen.queryByTestId('agent-stream-terminal')).toBeNull();
  expect(screen.getAllByTestId('agent-attention')).toHaveLength(1);
  expect(screen.getByTestId('agent-attention').closest('details')).toBeNull();
  expect(screen.getByText(claim).closest('details')).toBe(screen.getByTestId('agent-technical-details'));
});

it('keeps a refused write primary when the transport completes and the agent claims publication', () => {
  const claim = 'Tout est prêt et publié.';

  const props = {
    projectIdeMode: true,
    chatMode: 'build' as const,
    content: claim,
    annotations: [{ ...terminalError, status: 'complete', finishReason: 'stop', reason: 'finished' }],
  };

  const { rerender } = render(view({ ...props, writeRefused: true }));
  const details = screen.getByTestId('agent-technical-details') as HTMLDetailsElement;
  expect(details.open).toBe(false);
  expect(screen.getByText(claim).closest('details')).toBe(details);
  expect(screen.getByTestId('agent-attention').textContent).toContain('refusées');
  expect(screen.queryByTestId('agent-stream-terminal')).toBeNull();
  expect(screen.getByTestId('agent-attention').closest('details')).toBeNull();
  rerender(view({ ...props, messageId: 'unrelated' }));
  expect(screen.getByText(claim).closest('details')).toBeNull();
  expect(screen.queryByTestId('agent-attention')).toBeNull();
});

describe('contact delivery in generated projects', () => {
  const marker = '<div class="__boltArtifact__" data-message-id="aster" data-artifact-id="aster-0"></div>';

  const build = {
    projectIdeMode: true,
    chatMode: 'build' as const,
    annotations: [{ ...terminalError, status: 'complete', finishReason: 'stop', reason: 'finished' }],
  };

  it.each([
    [
      'fr',
      'Formulaire de contact fonctionnel. Envoi simulé en local.',
      'Si tu veux, je peux lancer le build.',
      'Aucun envoi réel n’est confirmé.',
    ],
    [
      'en',
      'The contact form works. Submission is simulated locally.',
      'If you want, I can run the build.',
      'Real message delivery is unconfirmed.',
    ],
  ] as const)('keeps the simulation explicit and preserves the activity in %s', (language, claim, offer, warning) => {
    const prose = '\n\n' + claim + '\n\n' + offer + '\n\nAster';

    const { rerender } = render(
      view(
        { ...build, content: marker + prose, contentIsParsed: true, originalSource: completeFile + prose },
        language,
      ),
    );

    const details = screen.getByTestId('agent-technical-details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(screen.getByText(claim).closest('details')).toBe(details);
    expect(screen.getByText(offer).closest('details')).toBe(details);
    expect(screen.getByText(warning, { exact: false }).closest('details')).toBeNull();
    expect(screen.getByTestId('parsed-artifact').closest('details')).toBeNull();
    expect(screen.getByText('Aster').closest('details')).toBeNull();
    rerender(view({ ...build, content: completeFile + prose }, language));
    expect(screen.getByText(claim).closest('details')).toBe(details);
    expect(screen.getByText(warning, { exact: false }).closest('details')).toBeNull();
    rerender(view({ ...build, content: completeFile + prose, writeRefused: true }, language));
    expect(screen.getByTestId('agent-attention').closest('details')).toBeNull();
    expect(screen.queryByText(warning, { exact: false })).toBeNull();
  });
});

it.each([
  [
    'fr',
    'Formulaire de contact fonctionnel. Envoi simulé en local.',
    'Si tu veux, je peux lancer le build.',
    'Aucun envoi réel',
  ],
  [
    'en',
    'The contact form works. Submission is simulated locally.',
    'If you want, I can run the build.',
    'Real message delivery',
  ],
] as const)(
  'does not certify a simulated form when verification was deferred without file actions (%s)',
  (language, claim, offer, warning) => {
    const props = { projectIdeMode: true, chatMode: 'build' as const, content: claim + '\n\n' + offer };
    const { rerender } = render(view(props, language));
    const details = screen.getByTestId('agent-technical-details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(screen.getByText(claim).closest('details')).toBe(details);
    expect(screen.getByText(offer).closest('details')).toBe(details);
    expect(screen.getByText(warning, { exact: false }).closest('details')).toBeNull();
    rerender(view({ ...props, chatMode: 'discuss' }, language));
    expect(screen.getByText(claim).closest('details')).toBeNull();
  },
);

it('preserves actionable errors and avoids treating examples or negations as simulated delivery', () => {
  const props = { projectIdeMode: true, chatMode: 'build' as const };
  const message = 'Formulaire de contact fonctionnel. Envoi simulé. Adresse du destinataire manquante.';
  const { rerender } = render(view({ ...props, content: completeFile + '\n' + message }));
  expect(screen.getByText('Adresse du destinataire manquante.').closest('details')).toBeNull();

  for (const text of [
    'Contact form submission is not simulated.',
    'Formulaire de contact. Simulation de prêt.',
    'Contact form. The order failed.',
  ]) {
    rerender(view({ ...props, content: completeFile + '\n' + text }));
    expect(screen.getByText(text).closest('details')).toBeNull();
    expect(screen.queryByText(/Aucun envoi réel/)).toBeNull();
  }

  rerender(view({ ...props, content: message, chatMode: 'discuss' }));
  expect(screen.getByText(message).closest('details')).toBeNull();
  rerender(view({ ...props, content: message }));
  expect(screen.getByText(message).closest('details')).toBeNull();
});

it.each([
  ['en', 'No app files'],
  ['fr', 'Aucun fichier'],
] as const)('explains an empty build without endorsing the reply (%s)', (language, notice) => {
  const receipt = { ...terminalError, status: 'incomplete', finishReason: 'stop', reason: 'no-files', fileActions: 0 };
  render(
    view({ projectIdeMode: true, chatMode: 'build', content: 'Portfolio ready', annotations: [receipt] }, language),
  );
  expect(screen.getByTestId('agent-stream-terminal').textContent).toContain(notice);
  expect(screen.getByText('Portfolio ready').closest('details')).not.toBeNull();
});

it('moves the refused reply evidence into the report only for the lifetime of its open target', () => {
  const claim = 'Tout est prêt et publié.';

  const report = (open: boolean) => (
    <PatchEvidenceProvider enabled>
      <section data-testid="thread">
        {view({ projectIdeMode: true, chatMode: 'build', content: claim, writeRefused: true })}
      </section>
      {open && (
        <aside>
          <PatchEvidenceTarget />
        </aside>
      )}
    </PatchEvidenceProvider>
  );

  const { rerender } = render(report(false));
  expect(screen.getByTestId('agent-attention').textContent).toContain('refusées');
  expect(screen.queryByText(claim)).toBeNull();
  rerender(report(true));
  expect(screen.getByText(claim).closest('aside')).not.toBeNull();
  expect(screen.getByText(claim).closest('details')).toBe(screen.getByTestId('agent-technical-details'));
  expect(screen.getByTestId('thread').textContent).not.toContain(claim);
  rerender(report(false));
  expect(screen.queryByText(claim)).toBeNull();
});
it.each(['fr', 'en'] as const)('renders stream and queue transitions in %s', (language) => {
  const ui = (running: boolean, content: string, reason: string, block?: 'save' | 'validation' | 'old' | 'unknown') => {
    const proposals: AgentPatchProposal[] = block
      ? [
          {
            id: 'fixture',
            artifactId: 'fixture',
            actionId: 'file',
            messageId: block === 'old' ? 'earlier' : 'm',
            filePath: '/workspace/a.ts',
            relativePath: 'a.ts',
            originalContent: '',
            proposedContent: 'a',
            createdAt: '',
            updatedAt: '',
            hunks: [],
            status: 'failed',
            conflit: block === 'old',
            validationDiagnostic:
              block === 'validation' || block === 'save'
                ? {
                    scope: 'file',
                    stageKey:
                      block === 'validation'
                        ? 'workbenchRuntime.patch.stage.validation'
                        : 'workbenchRuntime.patch.stage.save',
                    reasonKey: 'workbenchRuntime.patch.reason.unknown',
                  }
                : undefined,
          },
        ]
      : [];
    const annotations = running
      ? []
      : [
          createStreamTerminal({
            finishReason: reason,
            content,
            modeConstruction: true,
            fichiersRefuses: false,
            segments: 1,
            fileActions: reason === 'stop' && !block ? 0 : 1,
            messageId: 'm',
          }),
        ];

    const messages = [{ role: 'assistant' as const, id: 'm', content, annotations }];

    return (
      <MemoryRouter>
        <I18nextProvider i18n={createI18nInstance(language)}>
          <PatchEvidenceProvider enabled={!!block}>
            <Messages
              projectIdeMode
              chatMode="build"
              addToolResult={vi.fn()}
              isStreaming={running}
              writeIssues={replyWriteIssues(proposals)}
              refusedReplies={refusedReplyIds(proposals)}
              messages={messages}
            />
            {block && (
              <AgentPatchReviewQueue
                conversation
                proposals={proposals}
                isStreaming={running}
                buildMessages={messages}
              />
            )}
          </PatchEvidenceProvider>
        </I18nextProvider>
      </MemoryRouter>
    );
  };

  const { container, rerender } = render(ui(true, '', '', 'old'));

  const check = (expected: string[]) => {
    const lines = [
      ...container.querySelectorAll(
        '.bolt-agent-typing,[data-testid="agent-attention"],[data-testid="agent-stream-terminal"],[data-testid="agent-change-status"] [role="status"]',
      ),
    ].map((e) => e.textContent);

    expect(lines).toEqual(expected);
  };

  const fr = language === 'fr';
  const error = fr ? 'Une erreur a interrompu la réponse.' : 'An error interrupted the reply.';
  check([fr ? 'L’agent répond…' : 'The agent is responding…']);
  expect(screen.getByRole('button', { name: fr ? 'Détails des modifications' : 'Change details' })).toBeTruthy();
  rerender(ui(true, 'Testing', '', 'old'));
  check([]);
  expect(screen.getByText('Testing')).toBeTruthy();
  rerender(ui(false, 'Testing', 'stop', 'old'));
  expect(screen.getByTestId('agent-change-status').querySelector('[role="status"]')?.textContent).toBe(
    fr ? 'Certaines modifications restent à vérifier.' : 'Some changes need review.',
  );
  rerender(ui(false, 'Testing', 'length'));
  check([fr ? 'La réponse est incomplète.' : 'The reply is incomplete.']);
  rerender(ui(false, 'Testing', 'stop'));
  check([
    fr
      ? 'Aucun fichier d’application dans cette réponse. Vous pouvez relire votre demande avant de la renvoyer.'
      : 'No app files were provided in this reply. You can review your request before sending it again.',
  ]);
  rerender(ui(false, 'Testing', 'stop', 'save'));
  check([fr ? 'Certaines modifications n’ont pas pu être enregistrées.' : 'Some changes could not be saved.']);
  expect(screen.getByRole('button', { name: fr ? 'Détails et nouvelle tentative' : 'Details and retry' })).toBeTruthy();
  rerender(ui(false, 'Testing', 'stop', 'validation'));
  check([fr ? 'Des modifications ont été refusées lors de la validation.' : 'Some changes failed validation.']);
  rerender(ui(false, 'Testing', 'stop', 'unknown'));
  check([fr ? 'Certaines modifications n’ont pas pu être confirmées.' : 'Some changes could not be confirmed.']);
  rerender(ui(false, 'Testing', 'error', 'validation'));
  check([error]);
  rerender(ui(false, 'Testing', 'error'));
  check([error]);
});
