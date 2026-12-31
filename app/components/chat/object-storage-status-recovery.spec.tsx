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

  it.each(['en', 'fr'] as const)('checks the bucket once from the Objects toolbar in %s', async (language) => {
    const fetch = vi.fn().mockResolvedValueOnce(ready).mockResolvedValueOnce(list('note.txt'));

    let rejectCheck!: (reason: Error) => void;

    const pending = new Promise((_, reject) => {
      rejectCheck = reject;
    });
    fetch.mockReturnValueOnce(pending);
    vi.stubGlobal('fetch', fetch);

    const { container } = mount(language);
    await screen.findByText('note.txt');

    const toolbar = within(container.querySelector<HTMLElement>('.bolt-project-panel-toolbar')!);
    const check = toolbar.getByRole('button', { name: language === 'fr' ? 'Vérifier le bucket' : 'Check bucket' });
    expect(toolbar.getAllByRole('button')).toHaveLength(5);
    fireEvent.click(check);
    expect(check.matches(':disabled')).toBe(true);
    fireEvent.click(check);
    expect(fetch).toHaveBeenCalledTimes(3);

    const [url, options] = fetch.mock.calls[2];
    expect(url).toBe('/api/projects/synthetic-storage/ide-panel/object-storage');
    expect(options.method).toBe('POST');
    expect(Array.from(options.body.entries())).toEqual([['intent', 'ensure-bucket']]);

    rejectCheck(new Error('synthetic failure'));

    const copy = language === 'fr' ? baseChatAstFr : baseChatAstEn;
    await screen.findByText(copy['baseChatAst.storage.operationFailed']);
    expect(screen.queryByText(copy['baseChatAst.storage.bucketReady'])).toBeNull();
    expect(check.matches(':disabled')).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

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

  it.each([true, false])(
    'opens a move destination only on request without claiming success (list ok=%s)',
    async (ok) => {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(ready)
        .mockResolvedValueOnce(files)
        .mockResolvedValueOnce(response({ enabled: true, ok: true, moved: true, key: 'a/b/note.txt' }))
        .mockResolvedValueOnce(response({ enabled: true, objects: [], folders: ['a/'], nextPageToken: 'more' }))
        .mockResolvedValueOnce(response({ enabled: true, objects: [{ key: 'a/b/note.txt' }], folders: [] }, ok));
      vi.stubGlobal('fetch', fetch);
      mount();
      fireEvent.click(await screen.findByText('Rename / move'));

      const dialog = within(await screen.findByRole('dialog'));
      fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'a/b/note.txt' } });
      fireEvent.click(dialog.getByText('Move'));

      await screen.findByText(baseChatAstEn['baseChatAst.storage.unconfirmed']);
      expect(fetch).toHaveBeenCalledTimes(4);
      fireEvent.click(screen.getByRole('button', { name: /Open.*a\/b\// }));

      if (ok) {
        await screen.findByRole('group', { name: 'a/b/note.txt' });
      } else {
        await screen.findByRole('alert');
        expect(screen.queryByRole('group', { name: 'a/b/note.txt' })).toBeNull();
      }

      expect(Object.fromEntries(fetch.mock.calls[4][1].body)).toEqual({ intent: 'list', prefix: 'a/b/' });
      expect(fetch).toHaveBeenCalledTimes(5);
      expect(screen.queryByText(baseChatAstEn['baseChatAst.storage.objectMoved'])).toBeNull();
    },
  );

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

describe('Object Storage isolated toolbar contracts', () => {
  const ready = response({ enabled: true, provisioned: true });
  const root = response({ enabled: true, folders: ['slow/'], objects: [] });
  const updated = response({ enabled: true, folders: [], objects: [{ key: 'fresh.txt' }] });

  function fixture(...responses: unknown[]) {
    const fetch = vi.fn().mockResolvedValueOnce(ready).mockResolvedValueOnce(root);

    for (const result of responses) {
      fetch.mockResolvedValueOnce(result);
    }

    vi.stubGlobal('fetch', fetch);

    return fetch;
  }

  it.each(['en', 'fr'] as const)(
    'keeps the root after a late folder response and retries the root in %s',
    async (language) => {
      const copy = language === 'fr' ? chatFr : chatEn;
      const messages = language === 'fr' ? baseChatAstFr : baseChatAstEn;

      let finish!: (value: unknown) => void;

      const pending = new Promise((resolve) => {
        finish = resolve;
      });

      const fetch = fixture(pending, response({}, false), updated);
      mount(language);
      fireEvent.click(await screen.findByRole('button', { name: 'slow' }));
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
      fireEvent.click(screen.getByText(copy['chat.copy.up_12493f7d']));
      await screen.findByText(messages['baseChatAst.storage.unreachable']);
      await act(async () => {
        finish(response({ enabled: true, objects: [{ key: 'slow/late.txt' }], folders: ['slow/other/'] }));
        await pending;
      });
      expect(screen.queryByText(/late\.txt|other/)).toBeNull();
      expect(screen.queryByText(copy['chat.copy.theBucketIsEmpty_18809c5d'])).toBeNull();
      expect(screen.getByText(messages['baseChatAst.storage.unreachable'])).toBeTruthy();
      fireEvent.click(screen.getByText(copy['chat.copy.refresh_56e3badc']));
      await screen.findByText('fresh.txt');
      expect(screen.queryByText(messages['baseChatAst.storage.unreachable'])).toBeNull();
      expect(fetch.mock.calls.slice(1).map(([, init]) => Object.fromEntries(init.body))).toEqual(
        ['', 'slow/', '', ''].map((prefix) => ({ intent: 'list', prefix })),
      );
    },
  );

  it.each([
    { objects: [{ key: 'wrong.txt' }], folders: [] },
    { objects: [], folders: ['elsewhere/'] },
    { objects: [{}], folders: [] },
  ])('rejects a malformed list inside a folder %j', async (body) => {
    const fetch = fixture(
      response({ enabled: true, ...body }),
      response({ enabled: true, objects: [{ key: 'slow/current.txt' }], folders: [] }),
    );
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'slow' }));
    await screen.findByText(baseChatAstEn['baseChatAst.storage.unreachable']);
    expect(screen.queryByText(/wrong.txt|elsewhere/)).toBeNull();
    expect(screen.queryByText(chatEn['chat.copy.noObjectsUnderThisPrefix_a8bfd956'])).toBeNull();
    fireEvent.click(screen.getByText('Refresh'));
    await screen.findByText('current.txt');
    expect(fetch.mock.calls[3][1].body.get('prefix')).toBe('slow/');
  });

  it.each([
    response({}),
    response({ ok: true }),
    response({ enabled: true, ok: 'true' }),
    response({ enabled: true, ok: false }),
    response({ enabled: false, ok: true }),
    response({ enabled: true, ok: true, error: 'denied' }),
    response({ enabled: true, ok: true }, false),
    new Response('invalid JSON'),
  ])('rejects unconfirmed bucket checks without a follow-up list %#', async (reply) => {
    const fetch = fixture(reply, updated);
    mount();
    await screen.findByText('slow');
    fireEvent.click(screen.getByText('Check bucket'));
    await waitFor(() => expect(screen.getByText('Check bucket').closest('button')?.disabled).toBe(false));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(baseChatAstEn['baseChatAst.storage.bucketReady'])).toBeNull();
    expect(screen.getByText(baseChatAstEn['baseChatAst.storage.operationFailed'])).toBeTruthy();
  });

  it('refreshes exactly once after a confirmed bucket check', async () => {
    const fetch = fixture(response({ enabled: true, ok: true }), updated);
    mount();
    await screen.findByText('slow');
    fireEvent.click(screen.getByText('Check bucket'));
    await screen.findByText('fresh.txt');
    expect(fetch.mock.calls.slice(2).map(([, init]) => Object.fromEntries(init.body))).toEqual([
      { intent: 'ensure-bucket' },
      { intent: 'list', prefix: '' },
    ]);
  });

  it.each(['Upload files', 'Upload folder'])('opens the correct picker and preserves the path for %s', async (name) => {
    const fetch = fixture(response({ enabled: true, url: '/fixture' }), new Response(), updated);
    const { container } = mount();
    await screen.findByText('slow');

    const folder = name === 'Upload folder';

    const input = container.querySelector<HTMLInputElement>(
      folder ? 'input[webkitdirectory]' : 'input[type=file]:not([webkitdirectory])',
    )!;

    const picker = vi.spyOn(input, 'click').mockImplementation(() => undefined);
    fireEvent.click(screen.getByText(name));
    expect(picker).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);

    const file = new File(['sample'], 'sample.txt', { type: 'text/plain' });

    if (folder) {
      Object.defineProperty(file, 'webkitRelativePath', { value: 'nested/sample.txt' });
    }

    fireEvent.change(input, { target: { files: [file] } });
    await screen.findByText('fresh.txt');
    expect(Object.fromEntries(fetch.mock.calls[2][1].body)).toEqual({
      intent: 'upload-url',
      key: folder ? 'nested/sample.txt' : 'sample.txt',
      contentType: 'text/plain',
    });
    expect(fetch.mock.calls[3]).toEqual(['/fixture', expect.objectContaining({ method: 'PUT', body: file })]);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it.each([
    { enabled: true, error: 'denied', url: '/fixture' },
    { enabled: true, url: '   ' },
    { enabled: true, url: '/fixture', ok: false },
    { enabled: true, url: '/fixture', method: 'GET' },
    { url: '/fixture' },
  ])('rejects malformed folder upload instructions before PUT %j', async (body) => {
    const fetch = fixture(response(body), new Response(), updated);
    mount();
    await screen.findByText('slow');
    fireEvent.click(screen.getByText('Create folder'));

    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: '  ' } });
    fireEvent.click(dialog.getByText('Create folder'));
    expect(fetch).toHaveBeenCalledTimes(2);
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'nested' } });
    fireEvent.click(dialog.getByText('Create folder'));
    await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(2));
    await waitFor(() => expect(screen.getByText('Create folder').closest('button')?.disabled).toBe(false));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(screen.getByText(baseChatAstEn['baseChatAst.storage.folderCreateFailed'])).toBeTruthy();
  });

  it('drops cached rows after a forbidden refresh and retries without stale entries', async () => {
    const fetch = fixture(new Response(null, { status: 403 }), updated);
    mount();
    await screen.findByText('slow');
    fireEvent.click(screen.getByText('Refresh'));
    await screen.findByText(baseChatAstEn['baseChatAst.storage.unreachable']);
    expect(screen.queryByText('slow')).toBeNull();
    fireEvent.click(screen.getByText('Refresh'));
    await screen.findByText('fresh.txt');
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('does not report folder creation after a refused synthetic PUT', async () => {
    const fetch = fixture(response({ enabled: true, url: '/fixture' }), new Response(null, { status: 403 }));
    mount();
    await screen.findByText('slow');
    fireEvent.click(screen.getByText('Create folder'));

    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'nested' } });
    fireEvent.click(dialog.getByText('Create folder'));
    await screen.findByText(baseChatAstEn['baseChatAst.storage.folderCreateFailedHttp']);
    expect(screen.queryByText(baseChatAstEn['baseChatAst.storage.folderCreated'])).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('keeps first-run controls when the synthetic check lacks confirmation', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ enabled: true, provisioned: false }))
      .mockResolvedValueOnce(response({ enabled: true }))
      .mockResolvedValue(updated);
    vi.stubGlobal('fetch', fetch);
    mount();
    fireEvent.click(await screen.findByText('Enable Object Storage'));
    await screen.findByText(baseChatAstEn['baseChatAst.storage.enableFailed']);
    expect(screen.queryByText('Check bucket')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('Object Storage read-back evidence', () => {
  const ready = response({ enabled: true, provisioned: true });
  const file = response({ enabled: true, objects: [{ key: 'before.txt', size: 1 }], folders: [] });

  function simulate(...results: unknown[]) {
    const fetch = vi.fn().mockResolvedValueOnce(ready).mockResolvedValueOnce(file);

    for (const result of results) {
      fetch.mockResolvedValueOnce(result);
    }

    vi.stubGlobal('fetch', fetch);

    return fetch;
  }

  it.each(['fr', 'en'] as const)('rejects a negative list without inventing an empty state in %s', async (language) => {
    simulate(response({ enabled: true, ok: false, folders: [], objects: [] }));
    mount(language);
    await screen.findByText('before.txt');
    fireEvent.click(screen.getByText((language === 'fr' ? chatFr : chatEn)['chat.copy.refresh_56e3badc']));
    await screen.findByRole('alert');
    expect(screen.getByText('before.txt')).toBeTruthy();
  });

  it.each([
    response({ enabled: true, url: 'https://synthetic.invalid/object' }, false),
    response({ enabled: true, ok: false, url: 'https://synthetic.invalid/object' }),
    response({ enabled: true, url: ' ' }),
    response({ enabled: true, url: 'bogus' }),
  ])('does not open an unconfirmed link %#', async (reply) => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    simulate(reply);
    mount();
    fireEvent.click(await screen.findByText('Download'));
    await screen.findByText(baseChatAstEn['baseChatAst.storage.downloadLinkFailed']);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([file, response({ enabled: true, folders: [], objects: [], nextPageToken: 'another' })])(
    'holds success until a complete read proves absence %#',
    async (page) => {
      let release!: (value: unknown) => void;

      const pending = new Promise((resolve) => {
        release = resolve;
      });

      const fetch = simulate(response({ enabled: true, ok: true, deleted: true }), pending);
      mount();
      fireEvent.click(await screen.findByText('Delete'));
      fireEvent.click(within(await screen.findByRole('dialog')).getByText('Delete'));
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
      expect(screen.queryByText(baseChatAstEn['baseChatAst.storage.objectDeleted'])).toBeNull();
      release(page);
      await screen.findByText(baseChatAstEn['baseChatAst.storage.unconfirmed']);
      expect(screen.queryByText(baseChatAstEn['baseChatAst.storage.objectDeleted'])).toBeNull();
    },
  );

  it('keeps a single activation read', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ enabled: true, provisioned: false }))
      .mockResolvedValueOnce(response({ enabled: true, ok: true }))
      .mockResolvedValue(file);
    vi.stubGlobal('fetch', fetch);
    mount();
    fireEvent.click(await screen.findByText(chatEn['chat.copy.enableObjectStorage_3c4cc0c4']));
    await screen.findByText('before.txt');
    expect(fetch.mock.calls.map(([, init]) => init.body.get('intent'))).toEqual(['status', 'ensure-bucket', 'list']);
  });
});

describe('Object Storage page navigation', () => {
  it.each(['en', 'fr'] as const)('searches 1001 objects one page at a time in %s', async (language) => {
    const fr = language === 'fr';
    const next = fr ? 'Page suivante' : 'Next page';
    const first = fr ? 'Première page' : 'First page';
    const files = Array.from({ length: 1001 }, (_, i) => ({ key: 'bulk/q' + (i + 1) + '.txt', size: 2 }));
    const root = response({ enabled: true, folders: ['bulk/'], objects: [] });
    const page = response({ enabled: true, folders: [], objects: files.slice(0, 1000), nextPageToken: 'a+b/=' });

    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ enabled: true, provisioned: true }))
      .mockResolvedValueOnce(root)
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce(response({}, false))
      .mockResolvedValueOnce(response({ enabled: true, folders: [], objects: files.slice(1000) }))
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce(root);
    vi.stubGlobal('fetch', fetch);
    mount(language);
    fireEvent.click(await screen.findByText('bulk'));

    const search = screen.getByLabelText(fr ? 'Rechercher des objets' : 'Search objects');
    fireEvent.change(search, { target: { value: 'q1001' } });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(screen.queryByText(/No objects match|Aucun objet ne correspond/)).toBeNull();
    fireEvent.click(await screen.findByText(next));
    await screen.findByRole('alert');
    expect(fetch).toHaveBeenCalledTimes(4);
    fireEvent.click(screen.getByText(next));
    await screen.findByText('q1001.txt');
    expect(screen.queryByText(next)).toBeNull();
    expect(Object.fromEntries(fetch.mock.calls[4][1].body)).toEqual({
      intent: 'list',
      prefix: 'bulk/',
      pageToken: 'a+b/=',
    });
    fireEvent.change(search, { target: { value: 'other' } });
    expect(screen.queryByText('q1001.txt')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(5);
    fireEvent.click(screen.getByText(first));
    await screen.findByText(next);
    expect(fetch.mock.calls[5][1].body.has('pageToken')).toBe(false);
    fireEvent.click(screen.getByText(fr ? 'Dossier parent' : 'Up'));
    await screen.findByText('bulk');
    expect(Object.fromEntries(fetch.mock.calls[6][1].body)).toEqual({ intent: 'list', prefix: '' });
    expect((search as HTMLInputElement).value).toBe('');
    expect(screen.queryByText(next)).toBeNull();
  });

  it('ignores an old page after opening another folder', async () => {
    let finish!: (value: unknown) => void;

    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ enabled: true, provisioned: true }))
      .mockResolvedValueOnce(response({ enabled: true, folders: ['new/'], objects: [], nextPageToken: 'cursor' }))
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(response({ enabled: true, folders: [], objects: [{ key: 'new/current.txt' }] }));
    vi.stubGlobal('fetch', fetch);
    mount();
    fireEvent.click(await screen.findByText('Next page'));
    fireEvent.click(screen.getByText('new'));
    await screen.findByText('current.txt');
    await act(async () => {
      finish(response({ enabled: true, folders: [], objects: [{ key: 'old.txt' }], nextPageToken: 'old' }));
    });
    expect(screen.queryByText('old.txt')).toBeNull();
    expect(screen.queryByText('Next page')).toBeNull();
    expect(screen.getByText('current.txt')).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('stops on a repeated continuation token and keeps the visible page', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ enabled: true, provisioned: true }))
      .mockResolvedValueOnce(
        response({ enabled: true, folders: [], objects: [{ key: 'one.txt' }], nextPageToken: 'a' }),
      )
      .mockResolvedValueOnce(response({ enabled: true, folders: [], objects: [], nextPageToken: 'a' }));
    vi.stubGlobal('fetch', fetch);
    mount();
    fireEvent.click(await screen.findByText('Next page'));
    await screen.findByRole('alert');
    expect(screen.getByText('one.txt')).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
