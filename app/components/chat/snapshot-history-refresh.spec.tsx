/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { act, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { FinDeTour } from './FinDeTour';
import { pointsDeRestaurationParMessage } from './fin-de-tour';

// Run the private BaseChat effects and its event coalescer against the real turn UI.
const source = readFileSync(import.meta.dirname + '/BaseChat.tsx', 'utf8');
const start = source.indexOf('const refreshProjectSnapshots = useRef');
const effect = source.slice(start, source.indexOf('\n    /*', start));

const subscription = source.slice(
  source.indexOf('const pendingSnapshotReads'),
  source.indexOf('const PROJECT_PANEL_SLOW_LOAD_MS'),
);
type Rows = Parameters<typeof pointsDeRestaurationParMessage>[0];

const compiled = ts.transpileModule(
  subscription +
    '\nreturn function useHistory(projectId, currentWorkspaceId, setProjectSnapshots) { const projectIdeMode = true;\n' +
    effect +
    '\n}',
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;
const useHistory = new Function('useEffect', 'useRef', compiled)(useEffect, useRef) as (
  id: string,
  workspace: string | undefined,
  set: (rows: Rows) => void,
) => void;

function History({ project, workspace, language }: { project: string; workspace?: string; language: string }) {
  const [rows, setRows] = useState<Rows>([]);
  useHistory(project, workspace, setRows);

  const points = pointsDeRestaurationParMessage(rows);

  return (
    <>
      {['s1', 's2'].map((messageId) => (
        <FinDeTour
          key={messageId}
          language={language}
          messageId={messageId}
          statistiques={{ actions: 0, lignesLues: 0 }}
          point={points.get(messageId) ?? null}
        />
      ))}
    </>
  );
}

function response(...ids: string[]) {
  return Response.json({
    data: {
      snapshots: ids.map((id) => ({
        id,
        kind: 'automatic',
        createdAt: new Date().toISOString(),
        manifest: { checkpoint: { messageId: id } },
      })),
    },
  });
}

function receipt(snapshotId: string, workspaceId?: string) {
  window.dispatchEvent(
    new CustomEvent('vibecore:snapshots-changed', {
      detail: { projectId: 'p', workspaceId, messageId: snapshotId, snapshotId },
    }),
  );
}

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  vi.useFakeTimers();

  const read = vi.fn<typeof fetch>();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', read);

  const host = document.createElement('div');
  root = createRoot(host);

  return { host, read };
}

it.each([
  ['fr', 'Point de restauration créé'],
  ['en', 'Checkpoint made'],
])('keeps confirmed turns after late initial reads in %s', async (language, label) => {
  const { host, read } = setup();

  for (const workspace of [undefined, 'ws/a']) {
    let resolve!: (value: Response) => void;

    const initial = new Promise<Response>((done) => {
      resolve = done;
    });
    read.mockClear().mockReturnValueOnce(initial).mockResolvedValueOnce(response('s2', 's1'));
    await act(async () =>
      root.render(<History key={workspace ?? 'legacy'} project="p" workspace={workspace} language={language} />),
    );
    receipt('s1', workspace);
    receipt('s2', workspace);
    await act(async () => vi.advanceTimersByTimeAsync(40));
    expect(host.querySelectorAll('.bolt-fin-de-tour-ligne')).toHaveLength(2);
    expect(host.textContent).toContain(label);
    await act(async () => resolve(response()));
    expect(host.querySelectorAll('.bolt-fin-de-tour-ligne')).toHaveLength(2);
    expect(host.textContent).toContain(label);
    expect(read).toHaveBeenCalledTimes(2);

    for (const [url, options] of read.mock.calls) {
      expect(url).toBe('/api/projects/p/ide-panel/snapshots');
      expect(options?.cache).toBe('no-store');
      expect(options?.method ?? 'GET').toBe('GET');
    }
  }
});

it.each(['project', 'receipt'])(
  'keeps confirmed rows on failure and discards a late body after a new %s',
  async (change) => {
    const { host, read } = setup();

    let finish!: (data: unknown) => void;

    const body = new Promise((done) => {
      finish = done;
    });

    const pending = response();
    vi.spyOn(pending, 'json').mockReturnValue(body);
    read
      .mockResolvedValueOnce(response('s1'))
      .mockResolvedValueOnce(Response.json({}, { status: 403 }))
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(response('s2'));
    await act(async () => root.render(<History project="p" workspace="a" language="en" />));
    receipt('s2', 'a');
    await act(async () => vi.advanceTimersByTimeAsync(40));
    expect(host.textContent).toContain('Checkpoint made');
    receipt('s3', 'a');
    await act(async () => vi.advanceTimersByTimeAsync(40));
    expect(pending.json).toHaveBeenCalled();

    if (change === 'project') {
      await act(async () => root.render(<History project="q" workspace="a" language="en" />));
    } else {
      receipt('s4', 'a');
      await act(async () => vi.advanceTimersByTimeAsync(40));
    }

    expect(read.mock.calls[2][1]?.signal?.aborted).toBe(true);
    await act(async () => finish({ data: { snapshots: [] } }));
    expect(host.querySelector('[data-testid="fin-de-tour-s2"]')?.textContent).toContain('Checkpoint made');
    expect(read).toHaveBeenCalledTimes(4);
  },
);

it('keeps project history through workspace churn and a 429, refreshing only for active receipts', async () => {
  const { host, read } = setup();

  const show = (workspace?: string) =>
    act(async () => root.render(<History project="p" workspace={workspace} language="fr" />));
  read
    .mockResolvedValueOnce(response('s1'))
    .mockResolvedValueOnce(Response.json({}, { status: 429 }))
    .mockResolvedValueOnce(response('s2', 's1'));
  await show('a');

  for (const workspace of ['b', undefined, 'a']) {
    await show(workspace);
    expect(host.textContent).toContain('Point de restauration créé');
    expect(read).toHaveBeenCalledTimes(1);
  }

  receipt('other', 'b');
  receipt('other');
  await act(async () => vi.advanceTimersByTimeAsync(40));
  expect(read).toHaveBeenCalledTimes(1);
  receipt('s2', 'a');
  await act(async () => vi.advanceTimersByTimeAsync(40));
  expect(read).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('Point de restauration créé');
  await show('b');
  receipt('s3', 'b');
  await act(async () => vi.advanceTimersByTimeAsync(40));
  expect(read).toHaveBeenCalledTimes(3);
  expect(host.querySelectorAll('.bolt-fin-de-tour-ligne')).toHaveLength(2);
});

it('keeps the initial project read across workspace changes and clears it on a real project change', async () => {
  const { host, read } = setup();

  let finish!: (data: unknown) => void;

  const body = new Promise((done) => {
    finish = done;
  });

  const pending = response();
  vi.spyOn(pending, 'json').mockReturnValue(body);
  read
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(response('s2'))
    .mockResolvedValueOnce(Response.json({}, { status: 429 }));
  await act(async () => root.render(<History project="p" workspace="a" language="en" />));
  await act(async () => root.render(<History project="p" workspace="b" language="en" />));
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0][1]?.signal?.aborted).toBe(false);
  receipt('s2', 'b');
  await act(async () => vi.advanceTimersByTimeAsync(40));
  await act(async () => finish({ data: { snapshots: [] } }));
  expect(host.textContent).toContain('Checkpoint made');
  await act(async () => root.render(<History project="q" workspace="b" language="en" />));
  expect(host.textContent).not.toContain('Checkpoint made');
  expect(read.mock.calls[2][0]).toBe('/api/projects/q/ide-panel/snapshots');
  receipt('old', 'b');
  await act(async () => vi.advanceTimersByTimeAsync(40));
  expect(read).toHaveBeenCalledTimes(3);
});
