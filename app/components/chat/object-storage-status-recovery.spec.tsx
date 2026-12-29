/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PanelButton, PanelEmptyState, PanelInput, PanelToolTabs } from '~/components/project-ide/PanelPrimitives';
import { Badge } from '~/components/ui/Badge';
import { ConfirmationDialog } from '~/components/ui/Dialog';
import { InputDialog } from '~/components/ui/InputDialog';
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
    InputDialog,
    ConfirmationDialog,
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

describe('Object Storage browsing with synthetic responses', () => {
  const ready = response({ enabled: true, provisioned: true });
  const folders = response({ enabled: true, objects: [], folders: ['docs/'] });

  const files = response({
    enabled: true,
    objects: [{ key: 'docs/note.txt', contentType: 'text/plain' }],
    folders: [],
  });

  const empty = response({ enabled: true, objects: [], folders: [] });

  it.each(['fr', 'en'] as const)('filters folders and clears search on navigation in %s', async (language) => {
    const copy = language === 'fr' ? chatFr : chatEn;

    const fetch = vi
      .fn()
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(folders)
      .mockResolvedValueOnce(files)
      .mockResolvedValueOnce(empty);
    vi.stubGlobal('fetch', fetch);
    mount(language);
    await screen.findByRole('button', { name: 'docs' });
    expect(screen.queryByText(copy['chat.copy.theBucketIsEmpty_18809c5d'])).toBeNull();

    const search = screen.getByLabelText(copy['chat.copy.searchObjects_e9aa6bcc']);
    fireEvent.change(search, { target: { value: 'xyz' } });
    expect(screen.getByText(copy['chat.copy.noObjectsMatchYourSearch_15d8d7b9'])).toBeTruthy();
    fireEvent.change(search, { target: { value: 'DOC' } });
    expect(screen.queryByText(copy['chat.copy.noObjectsMatchYourSearch_15d8d7b9'])).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'docs' }));
    await screen.findByText('note.txt');
    expect(screen.getByText('text/plain')).toBeTruthy();
    expect(fetch.mock.calls[2][1].body.get('prefix')).toBe('docs/');
    fireEvent.click(screen.getByText(copy['chat.copy.up_12493f7d']));
    await screen.findByText(copy['chat.copy.theBucketIsEmpty_18809c5d']);
  });

  it.each(['key', 'prefix'])('confirms the exact %s before deletion', async (field) => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(field === 'key' ? files : folders)
      .mockResolvedValueOnce(response({ enabled: true, ok: true, deleted: 1 }))
      .mockResolvedValueOnce(empty);
    vi.stubGlobal('fetch', fetch);
    mount();

    const trigger = await screen.findByRole('button', { name: /^Delete/ });
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain(field === 'key' ? 'docs/note.txt' : 'docs/');
    fireEvent.click(within(dialog).getByText('Cancel'));
    expect(fetch).toHaveBeenCalledTimes(2);
    fireEvent.click(trigger);
    fireEvent.click(within(await screen.findByRole('dialog')).getByText('Delete'));
    await screen.findByText(chatEn['chat.copy.theBucketIsEmpty_18809c5d']);
    expect(Object.fromEntries(fetch.mock.calls[2][1].body)).toEqual({
      intent: 'delete-object',
      [field]: field === 'key' ? 'docs/note.txt' : 'docs/',
    });
  });

  it.each([true, false])('waits for rename and only reports a confirmed change (ok=%s)', async (ok) => {
    let finish!: (value: unknown) => void;

    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(files)
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(response({ enabled: true, folders: [], objects: [{ key: 'after.txt' }] }));
    vi.stubGlobal('fetch', fetch);
    mount();
    fireEvent.click(await screen.findByText('Rename / move'));

    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'after.txt' } });
    fireEvent.click(dialog.getByText('Move'));
    expect(screen.getByRole('status').textContent).toBe(baseChatAstEn['baseChatAst.storage.working']);
    expect(Object.fromEntries(fetch.mock.calls[2][1].body)).toEqual({
      intent: 'move',
      from: 'docs/note.txt',
      to: 'after.txt',
    });
    finish(response(ok ? { enabled: true, ok: true } : {}, ok));
    await screen.findByText(
      ok ? baseChatAstEn['baseChatAst.storage.objectMoved'] : baseChatAstEn['baseChatAst.storage.operationFailed'],
    );
    expect(screen.getByText(ok ? 'after.txt' : 'docs/note.txt')).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(ok ? 4 : 3);
  });

  it('does not claim an empty list after a failed refresh', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce(response({}, false));
    vi.stubGlobal('fetch', fetch);
    mount();
    await screen.findByText(chatEn['chat.copy.theBucketIsEmpty_18809c5d']);
    fireEvent.click(screen.getByText('Refresh'));
    await screen.findByRole('alert');
    expect(screen.queryByText(chatEn['chat.copy.theBucketIsEmpty_18809c5d'])).toBeNull();
  });

  it('adds a synthetic folder only after submitting its name', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce(response({ enabled: true, url: '/fixture' }))
      .mockResolvedValueOnce(new Response())
      .mockResolvedValueOnce(folders);

    vi.stubGlobal('fetch', fetch);
    mount();
    await screen.findByText(chatEn['chat.copy.theBucketIsEmpty_18809c5d']);
    fireEvent.click(screen.getByText('Create folder'));

    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'docs' } });
    expect(fetch).toHaveBeenCalledTimes(2);
    fireEvent.click(dialog.getByText('Create folder'));
    await screen.findByRole('button', { name: 'docs' });
    expect(Object.fromEntries(fetch.mock.calls[2][1].body)).toEqual({
      intent: 'upload-url',
      key: 'docs/',
      contentType: 'application/x-directory',
    });
    expect(fetch.mock.calls[3]).toEqual(['/fixture', expect.objectContaining({ method: 'PUT', body: '' })]);
    expect(screen.getByRole('status').textContent).toBe(baseChatAstEn['baseChatAst.storage.folderCreated']);
  });
});
