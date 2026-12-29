/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { fireEvent, render, cleanup } from '@testing-library/react';
import { createInstance } from 'i18next';
import React from 'react';
import { I18nextProvider } from 'react-i18next';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { PortSummary } from './PortSummary';
import { chatEn, chatFr } from '~/lib/i18n/catalogs/chat';

// Execute the actual private JSX and parsers, without mounting the IDE/runtime.
const source = readFileSync('app/components/chat/BaseChat.tsx', 'utf8');
const tree = ts.createSourceFile('BaseChat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const names = ['ProjectPortsPanel', 'ProjectPackagesPanel', 'runtimePortsFromPayload', 'resolvedBaseChatLanguage'];
const nodes = tree.statements.filter((node) => ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? ''));
expect(nodes).toHaveLength(names.length);

const compiled = ts.transpileModule(
  nodes.map((node) => node.getText(tree)).join('\n') + '\nreturn { ProjectPortsPanel, ProjectPackagesPanel };',
  {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
  },
).outputText;
afterEach(cleanup);

function panels(language: 'fr' | 'en') {
  const copy: Record<string, string> = language === 'fr' ? chatFr : chatEn;

  const bindings = {
    React,
    PortSummary,
    useState: React.useState,
    useEffect: React.useEffect,
    useTranslation: () => ({ t: (key: string) => copy[key] ?? key, i18n: { language } }),
    platformStateLabel: () => 'unknown',
    PanelEmptyState: () => null,
    PanelButton: (props: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props} />,
    PanelInput: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  };

  return new Function(...Object.keys(bindings), compiled)(...Object.values(bindings)) as Record<
    string,
    React.ComponentType<{
      data: unknown;
      standalone?: boolean;
      reload?: () => void;
      busy: boolean;
      projectId?: string;
      onSubmit: React.FormEventHandler;
    }>
  >;
}

describe.each(['fr', 'en'] as const)('Ports and Packages accessibility (%s)', (language) => {
  it.each([undefined, 'public', 'private'])('keeps visibility action canonical for %s', (visibility) => {
    const { ProjectPortsPanel } = panels(language);

    const { container } = render(
      <ProjectPortsPanel
        data={{
          ports: [{ port: 3000, ready: true }],
          portsState: { visibility: visibility ? { '3000': visibility } : {} },
        }}
        busy={false}
        projectId="synthetic"
        onSubmit={(event) => event.preventDefault()}
      />,
    );

    const input = container.querySelector<HTMLInputElement>('input[name="visibility"]')!;
    expect(input.value).toBe(visibility === 'private' ? 'public' : 'private');

    const copy = language === 'fr' ? chatFr : chatEn;
    expect(input.form?.querySelector('button')?.textContent).toBe(
      copy[visibility === 'private' ? 'chat.copy.makePublic_012e4893' : 'chat.copy.makePrivate_df1b5c0a'],
    );

    if (!visibility) {
      expect(container.querySelector('span.rounded')?.textContent).toBe(copy['chat.copy.portsVisibilityUnknown']);
      expect([...container.querySelectorAll<HTMLInputElement>('input[name="visibility"]')].map((item) => item.value))
        .toEqual(['private', 'public']);
    }
  });

  it('only opens ready previews, exposes complete addresses and keeps refresh separate from writes', async () => {
    const { ProjectPortsPanel } = panels(language);
    const copy = language === 'fr' ? chatFr : chatEn;
    const i18n = createInstance();
    await i18n.init({ lng: language, keySeparator: false, resources: { [language]: { translation: copy } } });

    const url = 'https://synthetic.example.invalid/long-preview-address';

    const data = {
      ports: [
        { port: 3000, name: 'Studio', ready: true, url },
        { port: 3001, type: 'API', ready: false, url },
        { port: 3002, ready: true, error: 'synthetic-internal-error', url },
        { port: 3003 },
        { port: 3004, ready: true },
      ],
      portsState: { primaryPort: 3000, visibility: { 3000: 'private', 3002: 'public', 3003: 'unknown' } },
    };

    let refreshes = 0;

    const view = (busy: boolean) => (
      <I18nextProvider i18n={i18n}>
        <ProjectPortsPanel
          standalone
          data={data}
          projectId="synthetic"
          busy={busy}
          reload={() => {
            refreshes++;
          }}
          onSubmit={() => {
            throw new Error('unexpected write');
          }}
        />
      </I18nextProvider>
    );

    const screen = render(view(false));
    const rows = screen.getAllByRole('group');
    expect(rows[0].textContent).toContain('Studio');
    expect(rows[0].textContent).toContain(copy['chat.ports.private']);
    expect(rows[0].textContent).toContain(copy['chat.copy.ready_75c05337']);
    expect(rows[1].querySelector('.port-details span')?.textContent).toBe(copy['chat.copy.portsVisibilityUnknown']);
    expect(rows[2].querySelector('.port-details span')?.textContent).toBe(copy['chat.copy.public_61c9b2b1']);
    expect(rows[3].querySelector('.port-details span')?.textContent).toBe(copy['chat.copy.portsVisibilityUnknown']);
    expect(rows[1].textContent).toContain('API');
    expect(rows[1].textContent).toContain(copy['chat.copy.starting_9493af05']);
    expect(rows[2].textContent).toContain(copy['chat.ports.unavailable']);
    expect(rows[2].textContent).not.toContain('synthetic-internal-error');
    expect(rows[3].textContent).toContain(copy['chat.ports.unavailable']);
    expect(rows[4].textContent).toContain(copy['chat.ports.noAddress']);
    expect(screen.getByRole('link').getAttribute('href')).toBe(url);
    expect(screen.getAllByText(url)).toHaveLength(3);

    const refresh = screen.getByRole('button', { name: copy['chat.copy.refresh_56e3badc'] });
    fireEvent.click(refresh);
    screen.rerender(view(true));
    fireEvent.click(refresh);
    expect(refreshes).toBe(1);
    expect(screen.container.querySelector('[aria-busy="true"]')).toBeTruthy();
  });

  it('exposes the selected manager and updates it without submitting', () => {
    const { ProjectPackagesPanel } = panels(language);

    let submissions = 0;

    const { container } = render(
      <ProjectPackagesPanel
        data={{ packageManager: 'npm' }}
        busy={false}
        onSubmit={(event) => {
          event.preventDefault();
          submissions++;
        }}
      />,
    );

    const group = container.querySelector('.bolt-project-package-manager-options')!;
    const buttons = [...group.querySelectorAll('button')];
    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false']);
    fireEvent.click(buttons[1]);
    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false', 'false']);
    expect(submissions).toBe(0);
  });
});
