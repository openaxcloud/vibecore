/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { fireEvent, render, cleanup } from '@testing-library/react';
import React from 'react';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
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
    React.ComponentType<{ data: unknown; busy: boolean; projectId?: string; onSubmit: React.FormEventHandler }>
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
      expect(container.textContent).toContain(copy['chat.copy.public_61c9b2b1']);
    }
  });

  it('distinguishes starting, ready and unavailable readiness without submitting', () => {
    const { ProjectPortsPanel } = panels(language);
    const copy = language === 'fr' ? chatFr : chatEn;
    const url = 'https://preview.invalid/' + 'a'.repeat(320);
    const ports = [{ port: 4101, ready: false }, { port: 4102, ready: true, url }, { port: 4103 }];

    let submissions = 0;

    const { getByText, getAllByRole } = render(
      <ProjectPortsPanel
        data={{ ports }}
        projectId="synthetic"
        busy={false}
        onSubmit={(event) => {
          event.preventDefault();
          submissions++;
        }}
      />,
    );

    expect(getByText(copy['chat.copy.unknown_50d8b4a9']).parentElement?.textContent).toContain(':4103');
    expect(getByText(copy['chat.copy.starting_9493af05']).parentElement?.textContent).toContain(':4101');
    expect(getByText(copy['chat.copy.ready_75c05337']).parentElement?.textContent).toContain(':4102');
    expect(Array.from(getByText(url).classList)).toEqual(expect.arrayContaining(['truncate', 'font-mono']));

    const links = getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe(url);

    for (const control of [...links, ...getAllByRole('button')]) {
      control.focus();
      expect(document.activeElement).toBe(control);
    }
    expect(submissions).toBe(0);
  });

  it.each(['true', 1])('shows unknown and never ready for non-boolean readiness %j', (ready) => {
    const { ProjectPortsPanel } = panels(language);
    const copy = language === 'fr' ? chatFr : chatEn;

    const { getByText, queryByText } = render(
      <ProjectPortsPanel
        data={{ ports: [{ port: 4104, ready }] }}
        projectId="synthetic"
        busy={false}
        onSubmit={(event) => event.preventDefault()}
      />,
    );

    expect(getByText(copy['chat.copy.unknown_50d8b4a9']).parentElement?.textContent).toContain(':4104');
    expect(queryByText(copy['chat.copy.ready_75c05337'])).toBeNull();
  });

  it('identifies each preview and modification by port in accessible names', () => {
    const { ProjectPortsPanel } = panels(language);
    const copy = language === 'fr' ? chatFr : chatEn;
    const ports = [4101, 4102].map((port) => ({ port, ready: true, url: `https://preview.invalid/${port}` }));

    const { getByRole } = render(
      <ProjectPortsPanel
        data={{ ports }}
        projectId="synthetic"
        busy={false}
        onSubmit={(event) => event.preventDefault()}
      />,
    );

    for (const { port } of ports) {
      expect(getByRole('link', { name: `${copy['chat.copy.openPreview_7a3aa872']} :${port}` }).tabIndex).toBe(0);

      for (const key of ['chat.copy.setPrimary_582333f3', 'chat.copy.makePrivate_df1b5c0a'] as const) {
        expect(getByRole('button', { name: `${copy[key]} :${port}` }).tabIndex).toBe(0);
      }
    }
  });

  it.each([
    ['install-package', 'succeeded', 0, 'success'],
    ['audit', 'succeeded', 1, 'success'],
    ['outdated', 'succeeded', 1, 'success'],
    ['install-package', 'succeeded', 1, 'error'],
    ['audit', 'failed', 1, 'error'],
    ['audit', 'failed', 0, 'error'],
    ['audit', undefined, 1, 'error'],
    ['audit', undefined, 0, 'success'],
  ] as const)('respects the %s outcome %s with exit %i', (intent, status, exitCode, expected) => {
    const { ProjectPackagesPanel } = panels(language);
    const run = { id: 'fixture', name: intent, intent, status, exitCode };

    const { container } = render(
      <ProjectPackagesPanel
        data={{ packagesState: { runs: [run] } }}
        busy={false}
        onSubmit={(event) => event.preventDefault()}
      />,
    );

    expect(container.querySelector('.bolt-project-package-sidebar article span')?.className).toBe(
      `text-bolt-elements-icon-${expected}`,
    );
  });

  it.each([
    [undefined, undefined, 'chat.copy.unknown_50d8b4a9'],
    ['succeeded', null, 'chat.copy.unknown_50d8b4a9'],
    ['running', undefined, 'chat.copy.working_3b4dfc97'],
    ['running', 0, 'chat.copy.working_3b4dfc97'],
    ['pending', 0, 'chat.copy.working_3b4dfc97'],
    ['queued', null, 'chat.copy.working_3b4dfc97'],
    ['cancelled', 0, 'chat.copy.unknown_50d8b4a9'],
    ['failed', undefined, 'chat.copy.failed_5f5f8758'],
  ] as const)('does not invent success or an exit code for %s with %s', (status, exitCode, key) => {
    const { ProjectPackagesPanel } = panels(language);
    const copy = language === 'fr' ? chatFr : chatEn;
    const run = { id: 'fixture', name: 'audit', intent: 'audit', status, exitCode };

    const { container } = render(
      <ProjectPackagesPanel
        data={{ packagesState: { runs: [run] } }}
        busy={false}
        onSubmit={(event) => event.preventDefault()}
      />,
    );

    const outcome = container.querySelector('.bolt-project-package-sidebar article span');
    expect(outcome?.textContent).toBe(copy[key]);
    expect(outcome?.classList.contains('text-bolt-elements-icon-success')).toBe(false);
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
