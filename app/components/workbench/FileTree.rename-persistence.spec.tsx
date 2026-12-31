/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { toast } from 'react-toastify';
import { afterEach, expect, it, vi } from 'vitest';
import { FileTree } from './FileTree';
import { createI18nInstance } from '~/lib/i18n/runtime';
import { workbenchStore as store } from '~/lib/stores/workbench';

const { transport } = vi.hoisted(() => ({ transport: vi.fn<typeof fetch>() }));

vi.mock('~/lib/runtime/RuntimeAdapterProvider', async () => {
  const { RemoteKubernetesRuntimeAdapter } = await import('@vibecore/runtime-remote');

  const runtimeAdapter = new RemoteKubernetesRuntimeAdapter({
    baseUrl: 'http://api.local/api/runtime',
    workspaceId: 'ws-test',
    fetchImpl: transport,
  });

  // Selecting the confirmed destination refreshes its contents independently of the mutations.
  runtimeAdapter.readFile = async () => ({ content: 'saved' });

  return { runtimeAdapter, getRuntimeAdapter: () => runtimeAdapter, useRuntimeAdapter: () => runtimeAdapter };
});

vi.mock('~/lib/stores/previews', async () => {
  const { atom } = await import('nanostores');

  return {
    PreviewsStore: class {
      previews = atom([]);
    },
  };
});

afterEach(() => {
  cleanup();
  store.setSelectedFile(undefined);
  store.unsavedFiles.set(new Set());
  store.files.set({});
  store.setDocuments({});
  transport.mockReset();
  vi.restoreAllMocks();
});

it.each(['POST', 'DELETE'])('keeps the draft and warns once when rename returns an unconfirmed %s', async (step) => {
  const source = '/home/project/note.txt';
  const renamed = vi.fn();
  const error = vi.spyOn(toast, 'error').mockReturnValue('notice');
  const success = vi.spyOn(toast, 'success').mockReturnValue('notice');

  store.files.set({ [source]: { type: 'file', content: 'saved', isBinary: false } });
  store.setDocuments(store.files.get());
  store.setDocumentContent(source, 'draft');
  store.setSelectedFile(source);
  expect(store.unsavedFiles.get().has(source)).toBe(true);

  transport.mockImplementation(async (_, init) => {
    if (init?.method !== step) {
      return new Response(null, { status: 204 });
    }

    // The user edits again while the affected request is in flight.
    store.setDocumentContent(source, 'latest draft');

    return new Response(
      JSON.stringify({
        code: 'PROJECT_FILE_PERSISTENCE_FAILED',
        retryable: false,
        persistence: { runtime: 'applied', manifest: 'unconfirmed' },
      }),
      { status: 409 },
    );
  });

  render(
    <I18nextProvider i18n={createI18nInstance('en')}>
      <FileTree
        files={store.files.get()}
        rootFolder="/home/project"
        hideRoot
        selectedFile={source}
        onPathRenamed={renamed}
      />
    </I18nextProvider>,
  );
  fireEvent.contextMenu(screen.getByText('note.txt'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));

  const input = await screen.findByRole('textbox');
  fireEvent.change(input, { target: { value: 'next.txt' } });
  fireEvent.keyDown(input, { key: 'Enter' });

  await waitFor(() => expect(error).toHaveBeenCalled());
  expect(error).toHaveBeenCalledExactlyOnceWith(
    'The workspace changed, but saving is unconfirmed. Check the files before making another change.',
  );
  expect(success).not.toHaveBeenCalled();
  expect(renamed).not.toHaveBeenCalled();

  const endpoint = 'http://api.local/api/runtime/workspaces/ws-test/files';
  const requests = transport.mock.calls.map(([url, init]) => [init?.method, String(url)]);
  const expected = [['POST', endpoint]];

  if (step === 'DELETE') {
    expected.push(['DELETE', endpoint + '?path=note.txt']);
  }

  expect(requests).toEqual(expected);
  expect(JSON.parse(transport.mock.calls[0][1]?.body as string)).toMatchObject({ path: 'next.txt', content: 'saved' });

  // This rebuilds the open editor from memory. A real reload needs a new store and a persisted workspace.
  store.setDocuments(store.files.get());
  expect(store.unsavedFiles.get().has(source)).toBe(true);
  expect(store.documents.get()[source]?.value).toBe('latest draft');
});
