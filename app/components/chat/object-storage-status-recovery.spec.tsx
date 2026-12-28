/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PanelButton, PanelEmptyState, PanelInput, PanelToolTabs } from '~/components/project-ide/PanelPrimitives';
import { Badge } from '~/components/ui/Badge';
import { baseChatAstEn, baseChatAstFr } from '~/lib/i18n/catalogs/base-chat-ast';
import { chatEn, chatFr } from '~/lib/i18n/catalogs/chat';

// Render the actual private component, not a duplicate state-machine fixture.
const source = readFileSync(resolve(import.meta.dirname, 'BaseChat.tsx'), 'utf8');
const tree = ts.createSourceFile('BaseChat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

const declaration = tree.statements.find(
  (node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'ProjectObjectStoragePanel',
);

if (!declaration) {
  throw new Error('Object Storage component missing');
}

const compiled = ts.transpileModule(`${declaration.getText(tree)}\nreturn ProjectObjectStoragePanel;`, {
  compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
}).outputText;

function mount(language: 'en' | 'fr' = 'en') {
  const copy: Record<string, string> =
    language === 'fr' ? { ...chatFr, ...baseChatAstFr } : { ...chatEn, ...baseChatAstEn };

  const t = (key: string) => copy[key] ?? key;

  const bindings = {
    React,
    useState: React.useState,
    useRef: React.useRef,
    useEffect: React.useEffect,
    useCallback: React.useCallback,
    PanelButton,
    PanelInput,
    PanelToolTabs,
    Badge,
    InputDialog: () => null,
    ConfirmationDialog: () => null,
    formatObjectStorageSize: () => '1 B',
    PanelEmptyState,
    useTranslation: () => ({ t, i18n: { language } }),
    resolvedBaseChatLanguage: () => language,
  };

  const Panel = new Function(...Object.keys(bindings), compiled)(...Object.values(bindings)) as React.ComponentType<{
    projectId: string;
    busy: boolean;
  }>;

  return render(<Panel projectId="synthetic-storage" busy={false} />);
}

const response = (body: unknown, ok = true) => ({ ok, json: async () => body });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Object Storage read-only status recovery', () => {
  it.each(['en', 'fr'] as const)('distinguishes a failed probe and retries only status in %s', async (language) => {
    let finishRetry: ((value: unknown) => void) | undefined;

    const retry = new Promise((resolve) => {
      finishRetry = resolve;
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ error: 'synthetic unavailable' }, false))
      .mockReturnValueOnce(retry);
    vi.stubGlobal('fetch', fetch);
    mount(language);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(language === 'fr' ? 'Impossible de joindre' : 'could not be reached');
    expect(screen.queryByRole('button', { name: /Enable Object Storage|Activer/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: language === 'fr' ? 'Réessayer' : 'Retry' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: /Enable Object Storage|Activer/i })).toBeNull();
    finishRetry!(response({ enabled: false, provisioned: false }));
    await screen.findByText(
      language === 'fr'
        ? chatFr['chat.copy.objectStorageIsNotAvailableYet_0f2325e6']
        : chatEn['chat.copy.objectStorageIsNotAvailableYet_0f2325e6'],
    );
    expect(screen.queryByRole('alert')).toBeNull();

    for (const [url, options] of fetch.mock.calls) {
      expect(url).toBe('/api/projects/synthetic-storage/ide-panel/object-storage');
      expect(options.method).toBe('POST');
      expect(options.body.get('intent')).toBe('status');
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([{}, { enabled: true }, { enabled: 'true', provisioned: false }])(
    'does not enable actions for malformed status %j',
    async (body) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(body)));
      mount();
      await screen.findByRole('alert');
      expect(screen.queryByRole('button', { name: 'Enable Object Storage' })).toBeNull();
    },
  );

  it('does not treat a non-success HTTP response as confirmed disabled', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ enabled: false, provisioned: false }, false)));
    mount();
    await screen.findByRole('alert');
    expect(screen.queryByText(chatEn['chat.copy.objectStorageIsNotAvailableYet_0f2325e6'])).toBeNull();
  });

  it('offers Enable only after a successful ready response confirms no bucket', async () => {
    const fetch = vi.fn().mockResolvedValue(response({ enabled: true, provisioned: false }));
    vi.stubGlobal('fetch', fetch);
    mount();
    await screen.findByRole('button', { name: 'Enable Object Storage' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].body.get('intent')).toBe('status');
  });
});

describe('Object Storage list and upload recovery', () => {
  const ready = response({ enabled: true, provisioned: true });
  const list = (key: string) => response({ enabled: true, objects: [{ key, size: 1 }], folders: [] });
  const signed = response({ enabled: true, url: '/fixture' });

  it('retains the last list on 503 and allows a fresh read', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(list('note.txt'))
      .mockResolvedValueOnce(Response.json({ error: 'offline' }, { status: 503 }))
      .mockResolvedValueOnce(list('updated.txt'));

    vi.stubGlobal('fetch', fetch);
    mount();
    await screen.findByText('note.txt');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText(baseChatAstEn['baseChatAst.storage.unreachable']);
    expect(screen.getByText('note.txt')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('updated.txt');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('ignores a delayed list for an earlier prefix', async () => {
    let finish!: (value: unknown) => void;

    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(ready)
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(list('new/photo.png'));
    vi.stubGlobal('fetch', fetch);
    mount();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByPlaceholderText('assets/'), { target: { value: 'new/' } });
    await screen.findByText('photo.png');
    await act(async () => {
      finish(list('old.txt'));
      await pending;
    });
    expect(screen.getByText('photo.png')).toBeTruthy();
    expect(screen.queryByText('old.txt')).toBeNull();
  });

  it('does not PUT or report disabled after an upload URL failure', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(list('note.txt'))
      .mockResolvedValueOnce(Response.json({ error: 'offline' }, { status: 503 }));

    vi.stubGlobal('fetch', fetch);

    const { container } = mount('fr');
    await screen.findByText('note.txt');
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['a'], 'a.txt')] } });
    await screen.findByText(baseChatAstFr['baseChatAst.storage.uploadFailedHttp']);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('shows an accepted upload even when the next PUT fails and keeps the failure visible', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(list('note.txt'))
      .mockResolvedValueOnce(signed)
      .mockResolvedValueOnce(new Response())
      .mockResolvedValueOnce(signed)
      .mockResolvedValueOnce(new Response(null, { status: 413 }))
      .mockResolvedValueOnce(list('first.txt'));

    vi.stubGlobal('fetch', fetch);

    const { container } = mount();
    await screen.findByText('note.txt');
    fireEvent.change(container.querySelector('input[type=file]')!, {
      target: { files: [new File(['a'], 'first.txt'), new File(['b'], 'second.txt')] },
    });
    await screen.findByText('first.txt');
    expect(screen.getByRole('status').textContent).toBe(baseChatAstEn['baseChatAst.storage.uploadFailedHttp']);
    expect(fetch).toHaveBeenCalledTimes(7);
  });
});
