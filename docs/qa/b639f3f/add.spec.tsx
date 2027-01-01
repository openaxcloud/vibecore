/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import React, { useRef } from 'react';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { IdePaletteProvider } from '~/components/chat/IdePaletteState';
import { useIdeSettingsFormDraft } from '~/components/chat/IdeSettingsDraftState';
import { PanelInput, PanelButton } from '~/components/project-ide/PanelPrimitives';
import { donneesDuFormulaire } from '~/lib/forms/donnees-du-formulaire';
import { baseChatAstFr, baseChatAstEn } from '~/lib/i18n/catalogs/base-chat-ast';
import { chatFr, chatEn } from '~/lib/i18n/catalogs/chat';
import { panelActionFailureMessage } from '~/lib/panel-action-failure';
import { libellePersonne } from '~/utils/person-label';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(cleanup);

// Compile the candidate's section, feedback and handler in isolation, following CollaborationDraftForm.spec.tsx.
const src = readFileSync('app/components/chat/BaseChat.tsx', 'utf8');
const tree = ts.createSourceFile('BaseChat.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function declaration(name: string, nodes = tree.statements) {
  const found = nodes.filter(ts.isFunctionDeclaration).find((n) => n.name?.text === name);

  if (!found) {
    throw Error(name);
  }

  return found;
}

const panel = declaration('ProjectIdeApiServicePanel').body!.statements;
const start = src.lastIndexOf('<section', src.indexOf('id="collaborator-identity-help"'));
const section = src.slice(start, src.indexOf('</section>', start) + 10);
const feedback = panel.find((n) => n.getText(tree).startsWith('const feedback ='))!.getText(tree);

const compiled = ts.transpileModule(
  [
    ...[
      'CollaborationDraftForm',
      'collaborationRoleLabel',
      'collaborationRoleDescription',
      'shouldResetIdePanelFormAfterSubmit',
    ].map((name) => declaration(name).getText(tree)),
    declaration('submit', panel).getText(tree),
    'return function Card({collaborators,error,actionNotice}) { const onSubmit = submit;',
    feedback,
    'return <>{feedback}',
    section,
    '</> }',
  ].join('\n'),
  { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } },
).outputText;

it.each(['fr', 'en'])('503 then confirmed addition in %s', async (lang) => {
  const fr = lang === 'fr';
  const copy: Record<string, string> = fr ? { ...chatFr, ...baseChatAstFr } : { ...chatEn, ...baseChatAstEn };
  const t = (key: string, args?: { status: number }) => copy[key]?.replace('{status}', String(args?.status)) ?? key;
  const alice = { id: 'a', userId: 'alice', displayName: 'Alice QA', roleKey: 'member' };
  const bob = { id: 'b', userId: 'bob', displayName: 'Bob QA', roleKey: 'viewer' };

  const state = {
    collaborators: [alice],
    error: undefined as string | undefined,
    actionNotice: undefined as string | undefined,
  };
  const fetch = vi
    .fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({}, { status: 503 }));
  const loadPanel = vi.fn(() => {
    state.collaborators = [alice, bob];
  });
  const setActionNotice = vi.fn((msg?: string) => {
    state.actionNotice = msg;
  });

  const dispatchEvent = vi.fn();

  const bindings = {
    React,
    useRef,
    useIdeSettingsFormDraft,
    PanelButton,
    PanelInput,
    libellePersonne,
    t,
    donneesDuFormulaire,
    panelActionFailureMessage,
    fetch,
    loadPanel,
    setActionNotice,
    window: { dispatchEvent },
    console: { warn: vi.fn(), error: vi.fn() },
    setBusy: vi.fn(),
    busy: false,
    terminalPermissions: {},
    setError: (msg?: string) => {
      state.error = msg;
    },
    projectId: 'p1',
    paneId: 'pane-a',
    panel: 'collaborators',
  };

  const Card = new Function(...Object.keys(bindings), compiled)(...Object.values(bindings));

  const ui = () => (
    <IdePaletteProvider projectId="p1" windowId="main">
      <Card {...state} />
    </IdePaletteProvider>
  );

  const view = render(ui());
  const add = view.getByRole('button', { name: fr ? 'Ajouter au projet' : 'Add to project' });
  const address = view.getByRole('textbox') as HTMLInputElement;
  const role = view.getByRole('combobox') as HTMLSelectElement;
  const saved = fr ? 'Collaborateur ajouté au projet.' : 'Collaborator added to the project.';

  const rows = () =>
    Array.from(view.container.querySelectorAll('.bolt-project-collaboration-row'), (el) => el.textContent);

  const first = fr ? 'Alice QAMembre' : 'Alice QAMember';
  expect(rows()).toEqual([expect.stringContaining(first)]);
  expect(view.container.querySelector('#collaborator-identity-help')?.textContent).toContain(
    fr
      ? 'compte existant. L’accès est immédiat. L’envoi d’invitations est indisponible.'
      : 'existing account. Access is granted immediately. Invitations are unavailable.',
  );
  fireEvent.change(address, { target: { value: 'bob@example.test' } });
  fireEvent.change(role, { target: { value: 'viewer' } });

  for (const count of [1, 2]) {
    await act(async () => {
      fireEvent.click(add);
    });
    view.rerender(ui());
    expect(fetch).toHaveBeenCalledTimes(count);

    const [url, init] = fetch.mock.calls[count - 1];
    expect([url, init.method]).toEqual(['/api/projects/p1/ide-panel/collaborators', 'POST']);

    const data = init.body as FormData;
    expect([data.get('userId'), data.get('roleKey')]).toEqual(['bob@example.test', 'viewer']);
    expect(dispatchEvent.mock.calls[count - 1][0].detail.ok).toBe(count === 2);

    if (count === 1) {
      expect(view.getByRole('alert').textContent).toContain('503');
      expect(view.queryByRole('status')).toBeNull();
      expect(setActionNotice.mock.calls).toEqual([[t('baseChatAst.panel.submitting')], [undefined]]);
      expect([address.value, role.value]).toEqual(['bob@example.test', 'viewer']);
      expect(loadPanel).not.toHaveBeenCalled();
      expect(rows()).toEqual([expect.stringContaining(first)]);
    }
  }
  expect(view.queryByRole('alert')).toBeNull();
  expect(view.getByRole('status').textContent).toBe(saved);
  expect(loadPanel).toHaveBeenCalledTimes(1);
  expect(loadPanel).toHaveBeenCalledWith({ silent: true });
  expect([address.value, role.value]).toEqual(['', 'member']);
  expect(rows()).toEqual([
    expect.stringContaining(first),
    expect.stringContaining(fr ? 'Bob QALecteur' : 'Bob QAViewer'),
  ]);
});
