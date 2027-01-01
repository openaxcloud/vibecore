/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { Socket } from 'node:net';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, StaticRouter, useSearchParams } from 'react-router';
import ts from 'typescript';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseHeading } from '~/components/database/DatabaseHeading';
import { usePanelActionFocus } from '~/components/project-ide/usePanelActionFocus';
import { baseChatAstEn, baseChatAstFr, type BaseChatAstKey } from '~/lib/i18n/catalogs/base-chat-ast';
import {
  __resetProjectPanelCacheForTests,
  PROJECT_PANEL_CACHE_MAX,
  readProjectPanelCache,
  writeProjectPanelCache,
} from '~/lib/ide/panel-payload-cache';
import { createPanelRequest, waitForPanelRetry } from '~/lib/ide/panel-request';
import { createSingleFlight } from '~/lib/ide/single-flight';
import { classNames } from '~/utils/classNames';
import { projectPanelRefreshIntervalMs } from '~/utils/project-panel-refresh';

/*
 * Execute the actual private wrapper and button, extracted by AST instead of
 * copying their logic. Only unrelated UI/store/localization dependencies are
 * seams. Responses below are explicit HTTP fixtures, never claimed as real DBs.
 */
const app = resolve(import.meta.dirname, '../..');

function declarations(file: string, names: string[]) {
  const source = readFileSync(resolve(app, file), 'utf8');
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  const nodes = tree.statements.filter(
    (node) =>
      (ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? '')) ||
      (ts.isVariableStatement(node) &&
        node.declarationList.declarations.some((d) => names.includes(d.name.getText(tree)))),
  );
  expect(nodes).toHaveLength(names.length);

  return nodes.map((node) => node.getText(tree).replace(/^export\s+/, '')).join('\n');
}

const wrapperSource = readFileSync(resolve(app, 'components/chat/BaseChat.tsx'), 'utf8');
const wrapperTree = ts.createSourceFile('BaseChat.tsx', wrapperSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

let fetchCallback = '';
let realtimeExpression = '';

function findFetch(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(wrapperTree) === 'realtimeLabel' && node.initializer) {
    realtimeExpression = node.initializer.getText(wrapperTree);
  }

  if (
    ts.isVariableDeclaration(node) &&
    node.name.getText(wrapperTree) === 'fetchPanel' &&
    node.initializer &&
    ts.isCallExpression(node.initializer)
  ) {
    fetchCallback = node.initializer.arguments[0].getText(wrapperTree);
  }

  node.forEachChild(findFetch);
}
findFetch(wrapperTree);

const compiled = ts.transpileModule(
  [
    declarations('components/chat/BaseChat.tsx', [
      'PROJECT_PANEL_FETCH_MAX_ATTEMPTS',
      'PROJECT_PANEL_FETCH_BASE_RETRY_MS',
      'panneauEnVol',
      'fetchProjectPanel',
      'emptySnapshotView',
      'SnapshotReadsContext',
      'createSnapshotReads',
      'idleSnapshotReads',
      'useSnapshotView',
      'useSnapshotSession',
      'useSnapshotHistory',
      'PROJECT_PANEL_SLOW_LOAD_MS',
      'projectPanelFetchMethod',
      'projectPanelFetchRetryDelay',
      'shouldRetryProjectPanelFetch',
      'shouldRetryProjectPanelNetworkError',
      'ProjectIdeApiServicePanel',
      'formatProjectPanelActionNotice',
    ]),
    declarations('components/project-ide/PanelPrimitives.tsx', [
      'PANEL_BUTTON_VARIANT_CLASSES',
      'PanelButton',
      'IdePanelHeader',
    ]),
    declarations('components/ui/PanelBoundary.tsx', ['PanelLoading']),
    `const extractedFetch = ${fetchCallback};`,
    `
    function Session({ projectId = 'fixture', viewerId = 'member', children }) {
      const reads = useSnapshotSession(projectId, viewerId);
      return <SnapshotReadsContext.Provider value={reads}>{children}</SnapshotReadsContext.Provider>;
    }
    function History() {
      const rows = useSnapshotHistory(React.useContext(SnapshotReadsContext));
      return <output data-history={rows.map(row => row.id).join(',')} />;
    }
    return { Session, History, Panel: ProjectIdeApiServicePanel, extractedFetch, slowLoadMs: PROJECT_PANEL_SLOW_LOAD_MS };
    `,
  ].join('\n'),
  { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } },
).outputText;

const nativeFetch = globalThis.fetch;

/*
 * Node's HTTP fetch needs its native AbortSignal, not jsdom's other realm.
 * The root Vite config aliases node:util to a browser polyfill. Load this
 * test-only primitive through Node's loader to retain the real HTTP contract.
 */
const { transferableAbortController } = createRequire(import.meta.url)('node:util') as typeof import('node:util');
vi.stubGlobal('AbortController', transferableAbortController().constructor);
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
afterAll(() => vi.unstubAllGlobals());

let language = 'en';
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language, resolvedLanguage: language } }),
}));

const translate = (key: string) => key;

const databaseHeading = () =>
  [...document.querySelectorAll('h2')].find((node) =>
    ['All databases', 'Toutes les bases de données'].includes(node.textContent ?? ''),
  );
type Extracted = {
  Session: React.ComponentType<React.PropsWithChildren<{ projectId?: string; viewerId?: string }>>;
  History: React.ComponentType;
  Panel: React.ComponentType<{
    projectId?: string;
    panel: string;
    initialPayload?: unknown;
    requestedWorkspaceId?: string;
  }>;
  extractedFetch: typeof fetch;
  slowLoadMs: number;
};

function wrapper(fetcher: typeof fetch, snapshot?: { status: string }): Extracted {
  const bindings = {
    React,
    DatabaseHeading,
    usePanelActionFocus,
    useSearchParams,
    useState: React.useState,
    useRef: React.useRef,
    useEffect: React.useEffect,
    useCallback: React.useCallback,
    createSingleFlight,
    createPanelRequest,
    waitForPanelRetry,
    readProjectPanelCache,
    writeProjectPanelCache,
    projectPanelRefreshIntervalMs,
    classNames,
    t: translate,
    useTranslation: () => ({ t: translate, i18n: { resolvedLanguage: 'en' } }),
    useStore: () => undefined,
    workbenchStore: { selectedFile: undefined },
    useProjectCollaboration: () => ({ snapshot }),
    dedupeCollaborationPresence: (rows: unknown[]) => rows,
    getErrorSurfacesCopy: () => ({ 'panelBoundary.loading': 'Loading' }),
    IDE_PRIMARY_ACCENT_CLASSES: '',
    panelTitle: () => 'Database',
    panelIcon: () => '',
    isPanelAuthError: () => false,
    PanelErrorBoundary: ({ children }: React.PropsWithChildren) => <>{children}</>,
    ProjectIdePanelContent: ({
      panel,
      onSubmit,
      data,
      busy,
    }: {
      panel: string;
      onSubmit: (body: FormData) => Promise<boolean>;
      data: { attempt?: string; realtime?: { status: string } };
      busy: boolean;
    }) => (
      <div
        data-panel-content
        data-realtime={data.realtime?.status}
        data-attempt={data.attempt}
        data-busy={String(busy)}
      >
        {panel === 'snapshots' && (
          <button
            data-test-create
            disabled={busy}
            onClick={() => {
              const body = new FormData();
              body.set('intent', 'create');
              void onSubmit(body);
            }}
          />
        )}
        {panel === 'extensions' && (
          <button
            data-test-install
            disabled={busy}
            onClick={() => {
              const body = new FormData();
              body.set('extensionAction', 'install');
              body.set('extension', 'alpha');
              void onSubmit(body);
            }}
          />
        )}
      </div>
    ),
    PanelEmptyState: () => <div data-empty />,
    fetch: fetcher,
  };
  return new Function(...Object.keys(bindings), compiled)(...Object.values(bindings)) as Extracted;
}

let root: Root | undefined;

function renderInRouter(children: React.ReactNode) {
  root!.render(<MemoryRouter>{children}</MemoryRouter>);
}

let server: Server | undefined;

const sockets = new Set<Socket>();
const pendingResponses = new Set<ServerResponse>();
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

async function until(predicate: () => boolean, timeout = 2000) {
  const limit = Date.now() + timeout;

  while (!predicate()) {
    if (Date.now() > limit) {
      throw new Error('Expected panel recovery did not occur');
    }

    await act(async () => {
      await pause(10);
    });
  }
}

async function listen(handler: RequestListener) {
  server = createServer((request, response) => {
    pendingResponses.add(response);
    response.on('close', () => pendingResponses.delete(response));
    handler(request, response);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));

  const address = server.address();

  if (!address || typeof address === 'string') {
    throw new Error('Expected an ephemeral loopback TCP port');
  }

  return `http://127.0.0.1:${address.port}`;
}

function send(response: ServerResponse, attempt: string) {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ status: 'ok', data: { attempt } }));
}

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => {
    for (const response of pendingResponses) {
      if (!response.writableEnded && !response.destroyed) {
        send(response, 'cleanup-only-fixture');
      }
    }
    await pause(20);
  });

  if (root) {
    await act(async () => root?.unmount());
  }

  root = undefined;
  await Promise.all(
    [...sockets].map(
      (socket) =>
        new Promise<void>((done) => {
          socket.once('close', done);
          socket.destroy();
        }),
    ),
  );

  if (server) {
    await new Promise<void>((done) => server!.close(() => done()));
  }

  server = undefined;
  document.body.innerHTML = '';
  __resetProjectPanelCacheForTests();
  language = 'en';
});

describe('actual panel wrapper: explicit Retry over loopback HTTP', () => {
  it('cancels shared A, serves B to two consumers and a remount, preserving another key and cache B', async () => {
    const requests: ServerResponse[] = [];

    let firstClosed = false;
    let otherRequests = 0;

    const origin = await listen((request, response) => {
      if (request.url?.includes('/other/')) {
        otherRequests += 1;
        send(response, 'other');

        return;
      }

      requests.push(response);

      if (requests.length === 1) {
        response.on('close', () => {
          firstClosed = !response.writableEnded;
        });
      }
    });

    const { Panel, slowLoadMs } = wrapper((input, init) => nativeFetch(new URL(String(input), origin), init));
    expect(slowLoadMs).toBe(7000);
    document.body.innerHTML = '<div id="root"></div>';

    const mount = () => (
      <>
        <Panel projectId="fixture" panel="database" />
        <Panel projectId="fixture" panel="database" />
        <Panel projectId="other" panel="database" />
      </>
    );
    root = createRoot(document.getElementById('root')!);
    await act(async () => renderInRouter(mount()));
    await until(() => requests.length === 1 && otherRequests === 1);
    await act(async () => {
      await pause(slowLoadMs + 30);
    });

    const retries = [...document.querySelectorAll('button')].filter(
      (button) => button.textContent === 'chat.copy.retry_9f5cd8a2',
    );
    expect(retries).toHaveLength(2);
    expect(retries[0].disabled).toBe(false);
    await act(async () => retries[0].click());
    await until(() => requests.length === 2 && firstClosed);
    expect(otherRequests).toBe(1);

    // The replacement remains pending across unmount/remount; no third GET.
    await act(async () => root!.unmount());
    root = createRoot(document.getElementById('root')!);
    await act(async () =>
      renderInRouter(
        <>
          <Panel projectId="fixture" panel="database" />
          <Panel projectId="fixture" panel="database" />
        </>,
      ),
    );
    expect(requests).toHaveLength(2);
    await act(async () => {
      send(requests[1], 'B');
      await pause(20);
    });
    await until(() => document.querySelectorAll('[data-attempt="B"]').length === 2);
    expect(readProjectPanelCache('fixture:database')?.payload.data.attempt).toBe('B');
    expect(readProjectPanelCache('other:database')?.payload.data.attempt).toBe('other');
    expect(requests).toHaveLength(2);
  }, 15_000);

  it('stops the actual fetch retry loop during backoff (controlled 503 transport and clock)', async () => {
    vi.useFakeTimers();

    const transport = vi.fn<typeof fetch>(async (_input, init) => {
      init?.signal?.throwIfAborted();
      return new Response('{}', { status: 503, headers: { 'retry-after': '5' } });
    });

    const { extractedFetch } = wrapper(transport);
    const controller = new AbortController();
    const result = extractedFetch('/api/projects/fixture/ide-panel/database', { signal: controller.signal });
    const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    await Promise.resolve();
    expect(transport).toHaveBeenCalledTimes(1);
    controller.abort();
    await vi.advanceTimersByTimeAsync(15_000);
    await rejected;
    expect(transport).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('database context before an initial response', () => {
  it.each([
    ['en', 'All databases'],
    ['fr', 'Toutes les bases de données'],
  ])('keeps %s context in the first render, pending response, error and recovery', async (locale, title) => {
    language = locale;

    const requests: ServerResponse[] = [];

    const origin = await listen((_request, response) => {
      requests.push(response);
    });

    const { Panel } = wrapper((input, init) => nativeFetch(new URL(String(input), origin), init));

    // No effect has run yet: absence of data must not mount the data consumer.
    const initial = renderToString(
      <StaticRouter location="/">
        <Panel projectId="fixture" panel="database" />
      </StaticRouter>,
    );
    expect(initial).toContain(title);
    expect(initial).toContain('aria-busy="true"');
    expect(initial).not.toContain('data-panel-content');
    expect(initial).not.toContain('data-empty');
    expect(requests).toHaveLength(0);

    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root')!);
    await act(async () => renderInRouter(<Panel projectId="fixture" panel="database" />));
    await until(() => requests.length === 1);
    expect(databaseHeading()?.textContent).toBe(title);
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(document.querySelector('[data-panel-content], [data-empty]')).toBeNull();

    // Real loopback HTTP failure, deliberately non-retryable transport status.
    await act(async () => {
      requests[0].writeHead(400, { 'content-type': 'application/json' });
      requests[0].end(JSON.stringify({ status: 'error' }));
      await pause(20);
    });
    await until(() => Boolean(document.querySelector('[role="alert"]')));
    expect(databaseHeading()?.textContent).toBe(title);
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(document.querySelector('[data-panel-content], [data-empty]')).toBeNull();

    const retry = document.querySelector<HTMLButtonElement>('[role="alert"] button')!;
    expect(retry.disabled).toBe(false);
    await act(async () => retry.click());
    await until(() => requests.length === 2);
    expect(databaseHeading()?.textContent).toBe(title);
    await act(async () => {
      send(requests[1], 'recovered');
      await pause(20);
    });
    await until(() => Boolean(document.querySelector('[data-attempt="recovered"]')));
    expect(document.querySelector('[role="alert"], [aria-busy="true"]')).toBeNull();
    expect(databaseHeading()).toBeUndefined(); // Context now belongs to the actual content.
  });

  it('does not imply loading without a project identifier', () => {
    const transport = vi.fn<typeof fetch>();
    const { Panel } = wrapper(transport);

    const initial = renderToString(
      <StaticRouter location="/">
        <Panel panel="database" />
      </StaticRouter>,
    );
    expect(initial).toContain('All databases');
    expect(initial).toContain('role="alert"');
    expect(initial).toContain('chat.copy.missingProjectIdReloadTheIde_66a40459');
    expect(initial).not.toContain('aria-busy="true"');
    expect(initial).not.toContain('data-panel-content');
    expect(transport).not.toHaveBeenCalled();
  });

  it('keeps an HTTP 200 error envelope out of the consumer and shows pending recovery', async () => {
    const requests: ServerResponse[] = [];

    const origin = await listen((_request, response) => {
      requests.push(response);

      if (requests.length === 1) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            status: 'error',
            error: { code: 'PANEL_UPSTREAM', message: 'fixture-only', retryable: true },
          }),
        );
      }
    });

    const { Panel } = wrapper((input, init) => nativeFetch(new URL(String(input), origin), init));
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root')!);
    await act(async () => renderInRouter(<Panel projectId="fixture" panel="database" />));
    await until(() => Boolean(document.querySelector('[role="alert"]')));
    expect(databaseHeading()?.textContent).toBe('All databases');
    expect(document.querySelector('[aria-busy="true"], [data-panel-content], [data-empty]')).toBeNull();

    const retry = document.querySelector<HTMLButtonElement>('[role="alert"] button')!;
    expect(retry.disabled).toBe(false);
    await act(async () => retry.click());
    await until(() => requests.length === 2);
    expect(databaseHeading()?.textContent).toBe('All databases');
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(document.querySelector('[role="alert"], [data-panel-content], [data-empty]')).toBeNull();
    await act(async () => {
      send(requests[1], 'recovered-envelope');
      await pause(20);
    });
    await until(() => Boolean(document.querySelector('[data-attempt="recovered-envelope"]')));
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('preserves recovery during the automatic poll after an error envelope', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

    const requests: ServerResponse[] = [];

    const origin = await listen((_request, response) => {
      requests.push(response);

      if (requests.length === 1) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            status: 'error',
            error: { code: 'PANEL_UPSTREAM', message: 'fixture-only', retryable: true },
          }),
        );
      }
    });

    const { Panel } = wrapper((input, init) => nativeFetch(new URL(String(input), origin), init));
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root')!);
    await act(async () => renderInRouter(<Panel projectId="fixture" panel="database" />));
    await until(() => Boolean(document.querySelector('[role="alert"]')));
    expect(projectPanelRefreshIntervalMs('database')).toBe(60_000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await until(() => requests.length === 2);
    expect(databaseHeading()?.textContent).toBe('All databases');
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(document.querySelector('[data-panel-content], [data-empty]')).toBeNull();

    const retry = document.querySelector<HTMLButtonElement>('[role="alert"] button')!;
    expect(retry.disabled).toBe(false);

    // Recovery stays actionable while the poll is in flight, including replacement.
    await act(async () => retry.click());
    await until(() => requests.length === 3);
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    await act(async () => {
      send(requests[2], 'recovered-from-poll');
      await pause(20);
    });
    await until(() => Boolean(document.querySelector('[data-attempt="recovered-from-poll"]')));
    expect(document.querySelector('[role="alert"], [aria-busy="true"]')).toBeNull();
  });

  it('keeps cached data mounted during a silent refresh', async () => {
    const requests: ServerResponse[] = [];

    const origin = await listen((_request, response) => {
      requests.push(response);
    });

    const { Panel } = wrapper((input, init) => nativeFetch(new URL(String(input), origin), init));
    writeProjectPanelCache('fixture:database', {
      payload: { status: 'ok', data: { attempt: 'cached' } },
      lastLoadedAt: new Date().toISOString(),
    });
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root')!);
    await act(async () => renderInRouter(<Panel projectId="fixture" panel="database" />));
    await until(() => requests.length === 1);
    expect(document.querySelector('[data-attempt="cached"]')).not.toBeNull();
    expect(databaseHeading()).toBeUndefined();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });
});

describe('panel cache arriving between render and effect', () => {
  const cached = (attempt: string) => ({
    payload: { status: 'ok', data: { attempt } },
    lastLoadedAt: new Date().toISOString(),
  });

  /*
   * Force the real interleaving without sleeps or changing the wrapper hooks:
   * another consumer populates the shared cache after this instance's render,
   * but before its initial passive effect chooses foreground/silent loading.
   */
  function SeedAfterRender({ children, cacheKey }: React.PropsWithChildren<{ cacheKey: string }>) {
    React.useLayoutEffect(() => {
      writeProjectPanelCache(cacheKey, cached('other-consumer'));
    }, [cacheKey]);
    return <>{children}</>;
  }

  function deferredResponse() {
    let resolve!: (response: Response) => void;

    const promise = new Promise<Response>((done) => {
      resolve = done;
    });

    return { promise, resolve };
  }

  function mount(children: React.ReactNode) {
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root')!);

    return act(async () => renderInRouter(children));
  }

  const loaded = (attempt: string) =>
    new Response(JSON.stringify(cached(attempt).payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  describe('confirmed project checkpoints', () => {
    const reply = (attempt: string, projectId = 'fixture', panel = 'snapshots') =>
      Response.json({
        panel,
        project: { id: projectId },
        status: 'ok',
        data: { attempt, snapshots: [{ id: attempt }] },
      });

    function checkpoint(projectId = 'fixture', snapshotId = 'new') {
      window.dispatchEvent(
        new CustomEvent('vibecore:snapshots-changed', { detail: { projectId, snapshotId, messageId: 'turn' } }),
      );
    }

    it('shares one silent GET across mounted views and ignores foreign or unconfirmed events', async () => {
      const refresh = deferredResponse();
      const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('old')).mockReturnValue(refresh.promise);
      const { Panel, Session } = wrapper(transport);
      await mount(
        <Session>
          <Panel projectId="fixture" panel="snapshots" requestedWorkspaceId="editor" />
          <Panel projectId="fixture" panel="snapshots" requestedWorkspaceId="editor" />
        </Session>,
      );
      await act(async () => {
        checkpoint('other');
        checkpoint('fixture', '');
        checkpoint('fixture', '   ');
      });
      expect(transport).toHaveBeenCalledTimes(1);
      await act(async () => checkpoint());
      expect(transport).toHaveBeenCalledTimes(2);

      const [url, init] = transport.mock.calls[1];
      expect(url).toBe('/api/projects/fixture/ide-panel/snapshots');
      expect(init?.method ?? 'GET').toBe('GET');
      expect(init?.cache).toBe('no-store');
      expect(document.querySelectorAll('[data-attempt="old"][data-busy="false"]')).toHaveLength(2);
      await act(async () => refresh.resolve(reply('new')));
      expect(document.querySelectorAll('[data-attempt="new"]')).toHaveLength(2);
    });

    it.each([403, 200] as const)('clears both views after a same-session denial (HTTP %i)', async (status) => {
      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply('previous'))
        .mockResolvedValueOnce(
          status === 403
            ? new Response(null, { status })
            : Response.json({ status: 'error', error: { code: 'PANEL_FORBIDDEN' } }),
        );

      const { Session, History, Panel } = wrapper(transport);
      await mount(
        <Session>
          <History />
          <Panel projectId="fixture" panel="snapshots" />
        </Session>,
      );
      expect(document.querySelector('[data-history="previous"]')).not.toBeNull();
      expect(document.querySelector('[data-attempt="previous"]')).not.toBeNull();
      await act(async () => checkpoint());
      expect(transport).toHaveBeenCalledTimes(2);
      expect(document.querySelector('[data-history=""]')).not.toBeNull();
      expect(document.querySelector('[data-attempt]')).toBeNull();
      expect(document.querySelector('[role="alert"]')).not.toBeNull();
    });

    it('replaces a silent GET only after manual creation is confirmed', async () => {
      const a = deferredResponse();
      const post = deferredResponse();
      const b = deferredResponse();

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply('previous'))
        .mockReturnValueOnce(a.promise)
        .mockReturnValueOnce(post.promise)
        .mockReturnValueOnce(b.promise);

      const { Session, History, Panel } = wrapper(transport);
      await mount(
        <Session>
          <History />
          <Panel projectId="fixture" panel="snapshots" />
        </Session>,
      );
      await act(async () => checkpoint());
      await act(async () => document.querySelector<HTMLButtonElement>('[data-test-create]')!.click());

      const methods = () => transport.mock.calls.map(([, init]) => init?.method ?? 'GET');
      expect(methods()).toEqual(['GET', 'GET', 'POST']);
      expect((transport.mock.calls[2][1]?.body as FormData).get('intent')).toBe('create');
      expect(transport.mock.calls[1][1]?.signal?.aborted).toBe(false);
      await act(async () => post.resolve(Response.json({ ok: true })));
      expect(transport.mock.calls[1][1]?.signal?.aborted).toBe(true);
      expect(methods()).toEqual(['GET', 'GET', 'POST', 'GET']);
      expect(transport.mock.calls[3][0]).toBe('/api/projects/fixture/ide-panel/snapshots');
      await act(async () => b.resolve(reply('created')));
      await act(async () => a.resolve(reply('obsolete')));
      expect(document.querySelector('[data-history="created"]')).not.toBeNull();
      expect(document.querySelector('[data-attempt="created"]')).not.toBeNull();
      expect(methods()).toEqual(['GET', 'GET', 'POST', 'GET']);
    });

    it('queues only one follow-up behind an older GET and survives an error envelope', async () => {
      const first = deferredResponse();

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply('stable'))
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce(Response.json({ status: 'error', error: { code: 'TEMP' } }))
        .mockResolvedValueOnce(reply('new'));

      const { Panel, Session } = wrapper(transport);
      await mount(
        <Session>
          <Panel projectId="fixture" panel="snapshots" />
        </Session>,
      );
      await act(async () => {
        checkpoint();
        checkpoint('fixture', 'next');
        checkpoint('fixture', 'third');
      });
      expect(transport).toHaveBeenCalledTimes(2);
      await act(async () => first.resolve(reply('old')));
      expect(transport).toHaveBeenCalledTimes(3);
      expect(document.querySelector('[data-attempt="stable"]')).not.toBeNull();
      expect(document.querySelector('[role="alert"]')).not.toBeNull();
      await act(async () => checkpoint('fixture', 'later'));
      expect(document.querySelector('[data-attempt="new"]')).not.toBeNull();
      expect(document.querySelector('[role="alert"]')).toBeNull();
    });

    it('keeps a late panel with history through invalidations during both A and B', async () => {
      const a = deferredResponse();
      const b = deferredResponse();
      const c = deferredResponse();

      const transport = vi
        .fn<typeof fetch>()
        .mockReturnValueOnce(a.promise)
        .mockReturnValueOnce(b.promise)
        .mockReturnValueOnce(c.promise);

      const { Panel, Session, History } = wrapper(transport);

      const tree = (visible: boolean) => (
        <Session>
          <History />
          {visible && <Panel projectId="fixture" panel="snapshots" />}
        </Session>
      );

      await mount(tree(false));
      expect(transport).toHaveBeenCalledTimes(1);
      await act(async () => {
        checkpoint();
        checkpoint('fixture', 'second');
        renderInRouter(tree(true));
      });
      expect(transport).toHaveBeenCalledTimes(1);
      await act(async () => a.resolve(reply('obsolete')));
      expect(transport).toHaveBeenCalledTimes(2);
      expect(document.querySelector('[data-history=""]')).not.toBeNull();
      expect(document.querySelector('[data-attempt="obsolete"]')).toBeNull();
      await act(async () => {
        checkpoint('fixture', 'third');
        checkpoint('fixture', 'fourth');
        b.resolve(new Response('invalid JSON'));
      });
      expect(transport).toHaveBeenCalledTimes(3);
      await act(async () => c.resolve(reply('latest')));
      expect(document.querySelector('[data-history="latest"]')).not.toBeNull();
      expect(document.querySelector('[data-attempt="latest"]')).not.toBeNull();
      expect(transport).toHaveBeenCalledTimes(3);
    });

    it('retries a history-initiated GET and recovers on a checkpoint after exhausted retries', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      const transport = vi
        .fn<typeof fetch>()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockRejectedValueOnce(new Error('still offline'))
        .mockResolvedValueOnce(reply('confirmed'));

      const { Session, History, Panel } = wrapper(transport);
      await mount(
        <Session>
          <History />
        </Session>,
      );
      await act(async () =>
        renderInRouter(
          <Session>
            <History />
            <Panel projectId="fixture" panel="snapshots" />
          </Session>,
        ),
      );
      expect(transport).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2500);
      });
      expect(transport).toHaveBeenCalledTimes(3);
      expect(document.querySelector('[role="alert"]')).not.toBeNull();
      await act(async () => checkpoint('fixture', 'confirmed'));
      expect(transport).toHaveBeenCalledTimes(4);

      for (const [url, init] of transport.mock.calls) {
        expect(url).toBe('/api/projects/fixture/ide-panel/snapshots');
        expect(init?.method ?? 'GET').toBe('GET');
        expect(init?.cache).toBe('no-store');
      }
      expect(document.querySelector('[data-history="confirmed"]')).not.toBeNull();
      expect(document.querySelector('[data-attempt="confirmed"]')).not.toBeNull();
    });

    it('isolates projects and viewers even if the next response fails or belongs elsewhere', async () => {
      const late = deferredResponse();

      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply('private'))
        .mockReturnValueOnce(late.promise)
        .mockResolvedValueOnce(reply('foreign'))
        .mockResolvedValueOnce(reply('wrong-panel', 'other', 'overview'))
        .mockResolvedValueOnce(reply('correct', 'other'))
        .mockResolvedValueOnce(new Response(null, { status: 403 }));

      const { Session, History, Panel } = wrapper(transport);

      const tree = (projectId: string, viewerId: string) => (
        <Session projectId={projectId} viewerId={viewerId}>
          <History />
          <Panel projectId={projectId} panel="snapshots" />
        </Session>
      );

      await mount(tree('fixture', 'one'));
      expect(document.querySelector('[data-history="private"]')).not.toBeNull();
      await act(async () => checkpoint());
      await act(async () => renderInRouter(tree('other', 'one')));
      expect(transport.mock.calls[1][1]?.signal?.aborted).toBe(true);
      await act(async () => late.resolve(reply('late')));
      await act(async () => checkpoint());
      expect(transport).toHaveBeenCalledTimes(3);
      expect(document.querySelector('[data-history=""]')).not.toBeNull();
      expect(document.querySelector('[data-attempt]')).toBeNull();
      await act(async () => checkpoint('other'));
      expect(document.querySelector('[data-attempt]')).toBeNull();
      await act(async () => checkpoint('other', 'next'));
      expect(document.querySelector('[data-attempt="correct"]')).not.toBeNull();
      await act(async () => renderInRouter(tree('other', 'two')));
      expect(document.querySelector('[data-history=""]')).not.toBeNull();
      expect(document.querySelector('[data-attempt]')).toBeNull();
      expect(document.querySelector('[role="alert"]')).not.toBeNull();
    });

    it('drops queued and future refreshes when switching away from snapshots', async () => {
      const first = deferredResponse();
      const transport = vi.fn<typeof fetch>().mockReturnValueOnce(first.promise).mockResolvedValueOnce(loaded('other'));
      const { Panel, Session } = wrapper(transport);
      await mount(
        <Session>
          <Panel projectId="fixture" panel="snapshots" />
        </Session>,
      );
      await act(async () => checkpoint());
      await act(async () => renderInRouter(<Panel key="other" projectId="fixture" panel="overview" />));
      await act(async () => first.resolve(reply('old')));
      await act(async () => checkpoint());
      expect(transport).toHaveBeenCalledTimes(2);
      expect(document.querySelector('[data-attempt="other"]')).not.toBeNull();
    });
  });

  it('does not expose transient settings controls to Tab before the first response', async () => {
    const response = deferredResponse();
    const { Panel } = wrapper(() => response.promise);

    let firstContent: Element | null | undefined;

    function ObserveFirstCommit() {
      React.useLayoutEffect(() => {
        firstContent = document.querySelector('[data-panel-content]');
      }, []);

      return <Panel projectId="fixture" panel="settings" />;
    }

    await mount(<ObserveFirstCommit />);
    expect(firstContent).toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    await act(async () => response.resolve(loaded('fresh')));
    expect(document.querySelector('[data-attempt="fresh"]')).not.toBeNull();
  });

  it('keeps a cold instance loading until its response despite another consumer warming the cache', async () => {
    const response = deferredResponse();
    const transport = vi.fn<typeof fetch>(() => response.promise);
    const { Panel } = wrapper(transport);
    await mount(
      <SeedAfterRender cacheKey="fixture:security">
        <Panel projectId="fixture" panel="security" />
      </SeedAfterRender>,
    );
    expect(transport).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(document.querySelector('[data-panel-content]')).toBeNull();
    await act(async () => response.resolve(loaded('fresh')));

    const content = document.querySelector('[data-attempt="fresh"]');
    expect(content).not.toBeNull();
    expect(content?.getAttribute('data-busy')).toBe('false');
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(readProjectPanelCache('fixture:security')?.payload.data.attempt).toBe('fresh');
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('leaves Retry actionable after a failed cold load despite the late cache entry', async () => {
    const response = deferredResponse();
    const transport = vi.fn<typeof fetch>(() => response.promise);
    const { Panel } = wrapper(transport);
    await mount(
      <SeedAfterRender cacheKey="fixture:security">
        <Panel projectId="fixture" panel="security" />
      </SeedAfterRender>,
    );
    await act(async () => response.resolve(new Response('{}', { status: 400 })));

    const retry = document.querySelector<HTMLButtonElement>('[role="alert"] button');
    expect(retry).not.toBeNull();
    expect(retry?.disabled).toBe(false);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('shares a cold request across consumers and keeps the survivor usable after one unmounts', async () => {
    const response = deferredResponse();
    const transport = vi.fn<typeof fetch>(() => response.promise);
    const { Panel } = wrapper(transport);
    await mount(
      <SeedAfterRender cacheKey="fixture:security">
        <Panel key="first" projectId="fixture" panel="security" />
        <Panel key="second" projectId="fixture" panel="security" />
      </SeedAfterRender>,
    );
    expect(transport).toHaveBeenCalledTimes(1);
    await act(async () =>
      renderInRouter(
        <SeedAfterRender cacheKey="fixture:security">
          <Panel key="second" projectId="fixture" panel="security" />
        </SeedAfterRender>,
      ),
    );
    await act(async () => response.resolve(loaded('shared')));
    expect(document.querySelectorAll('[data-attempt="shared"]')).toHaveLength(1);
    expect(document.querySelector('[data-attempt="shared"]')?.getAttribute('data-busy')).toBe('false');
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['other', 'security'],
    ['fixture', 'logs'],
  ])('keeps a keyed switch to %s/%s independent from the abandoned request', async (projectId, panel) => {
    const oldResponse = deferredResponse();
    const nextResponse = deferredResponse();

    const transport = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(oldResponse.promise)
      .mockReturnValueOnce(nextResponse.promise);

    const { Panel } = wrapper(transport);
    await mount(
      <SeedAfterRender cacheKey="fixture:security">
        <Panel key="fixture:security" projectId="fixture" panel="security" />
      </SeedAfterRender>,
    );
    await act(async () => renderInRouter(<Panel key={`${projectId}:${panel}`} projectId={projectId} panel={panel} />));
    expect(transport).toHaveBeenCalledTimes(2);
    await act(async () => oldResponse.resolve(loaded('old')));
    expect(document.querySelector('[data-panel-content]')).toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(readProjectPanelCache(`${projectId}:${panel}`)).toBeUndefined();
    await act(async () => nextResponse.resolve(loaded('next')));
    expect(document.querySelector('[data-attempt="next"]')?.getAttribute('data-busy')).toBe('false');
    expect(readProjectPanelCache('fixture:security')?.payload.data.attempt).toBe('old');
    expect(readProjectPanelCache(`${projectId}:${panel}`)?.payload.data.attempt).toBe('next');
  });

  it('keeps a genuinely seeded stale view usable while its refresh is pending and after failure', async () => {
    const response = deferredResponse();
    const transport = vi.fn<typeof fetch>(() => response.promise);
    const { Panel } = wrapper(transport);
    writeProjectPanelCache('fixture:security', cached('stale'));
    await mount(<Panel projectId="fixture" panel="security" />);
    expect(document.querySelector('[data-attempt="stale"]')?.getAttribute('data-busy')).toBe('false');
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    await act(async () => response.resolve(new Response('{}', { status: 400 })));
    expect(document.querySelector('[data-attempt="stale"]')?.getAttribute('data-busy')).toBe('false');
    expect(document.querySelector<HTMLButtonElement>('[role="alert"] button')?.disabled).toBe(false);
    expect(readProjectPanelCache('fixture:security')?.payload.data.attempt).toBe('stale');
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('survives StrictMode replay with one SSR consumer and one cold consumer of the same request', async () => {
    const response = deferredResponse();
    const transport = vi.fn<typeof fetch>(() => response.promise);
    const { Panel } = wrapper(transport);
    await mount(
      <React.StrictMode>
        <SeedAfterRender cacheKey="fixture:security">
          <Panel projectId="fixture" panel="security" initialPayload={cached('ssr').payload} />
          <Panel projectId="fixture" panel="security" />
        </SeedAfterRender>
      </React.StrictMode>,
    );
    expect(transport).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-attempt="ssr"]')?.getAttribute('data-busy')).toBe('false');
    expect(document.querySelectorAll('[aria-busy="true"]')).toHaveLength(1);
    await act(async () => response.resolve(loaded('strict-shared')));
    expect(document.querySelectorAll('[data-attempt="strict-shared"][data-busy="false"]')).toHaveLength(2);
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['security', 400],
    ['database', 200],
  ])('recovers %s through explicit Retry after HTTP %i with a late cache entry', async (panel, status) => {
    const first = deferredResponse();
    const second = deferredResponse();
    const transport = vi.fn<typeof fetch>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { Panel } = wrapper(transport);
    const key = `fixture:${panel}`;
    await mount(
      <SeedAfterRender cacheKey={key}>
        <Panel projectId="fixture" panel={panel} />
      </SeedAfterRender>,
    );
    await act(async () =>
      first.resolve(
        new Response(
          JSON.stringify({
            status: 'error',
            data: null,
            error: { code: 'UPSTREAM', message: 'fixture', retryable: true },
          }),
          { status },
        ),
      ),
    );

    const retry = document.querySelector<HTMLButtonElement>('[role="alert"] button');
    expect(retry).not.toBeNull();
    expect(retry?.disabled).toBe(false);
    expect(readProjectPanelCache(key)?.payload.data.attempt).toBe('other-consumer');
    await act(async () => retry!.click());
    expect(transport).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    await act(async () => second.resolve(loaded('retry-recovered')));
    expect(document.querySelector('[data-attempt="retry-recovered"]')?.getAttribute('data-busy')).toBe('false');
    expect(document.querySelector('[role="alert"], [aria-busy="true"]')).toBeNull();
    expect(readProjectPanelCache(key)?.payload.data.attempt).toBe('retry-recovered');
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('keeps committed cached content usable when the shared cache is evicted before passive effects', async () => {
    function EvictAfterRender({ children }: React.PropsWithChildren) {
      React.useLayoutEffect(() => {
        for (let index = 0; index < PROJECT_PANEL_CACHE_MAX; index += 1) {
          writeProjectPanelCache(`other-${index}:security`, cached(`unrelated-${index}`));
        }
      }, []);
      return <>{children}</>;
    }

    const response = deferredResponse();
    const transport = vi.fn<typeof fetch>(() => response.promise);
    const { Panel } = wrapper(transport);
    writeProjectPanelCache('fixture:security', cached('committed-before-eviction'));
    await mount(
      <EvictAfterRender>
        <Panel projectId="fixture" panel="security" />
      </EvictAfterRender>,
    );
    expect(readProjectPanelCache('fixture:security')).toBeUndefined();
    expect(document.querySelector('[data-attempt="committed-before-eviction"]')?.getAttribute('data-busy')).toBe(
      'false',
    );
    await act(async () => response.resolve(new Response('{}', { status: 400 })));
    expect(document.querySelector('[data-attempt="committed-before-eviction"]')?.getAttribute('data-busy')).toBe(
      'false',
    );
    expect(document.querySelector<HTMLButtonElement>('[role="alert"] button')?.disabled).toBe(false);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('preserves committed content after HTTP failure when normal cache capacity evicts its entry', async () => {
    function EvictAfterRender({ children }: React.PropsWithChildren) {
      React.useLayoutEffect(() => {
        for (let index = 0; index < PROJECT_PANEL_CACHE_MAX; index += 1) {
          writeProjectPanelCache(`other-${index}:security`, cached(`unrelated-${index}`));
        }
      }, []);
      return <>{children}</>;
    }

    const response = deferredResponse();
    const transport = vi.fn<typeof fetch>(() => response.promise);
    const { Panel } = wrapper(transport);
    writeProjectPanelCache('fixture:security', cached('committed-before-failure'));
    await mount(
      <EvictAfterRender>
        <Panel projectId="fixture" panel="security" />
      </EvictAfterRender>,
    );
    expect(readProjectPanelCache('fixture:security')).toBeUndefined();
    await act(async () => response.resolve(new Response('{}', { status: 400 })));
    expect(document.querySelector('[data-attempt="committed-before-failure"]')?.getAttribute('data-busy')).toBe(
      'false',
    );
    expect(document.querySelector<HTMLButtonElement>('[role="alert"] button')?.disabled).toBe(false);
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('uses newly committed content after cache eviction when its initial-load effect reruns', async () => {
    const first = deferredResponse();
    const refresh = deferredResponse();
    const transport = vi.fn<typeof fetch>().mockReturnValueOnce(first.promise).mockReturnValueOnce(refresh.promise);
    const { Panel } = wrapper(transport);
    await mount(<Panel projectId="fixture" panel="security" />);
    await act(async () => first.resolve(loaded('committed-after-mount')));

    for (let index = 0; index < PROJECT_PANEL_CACHE_MAX; index += 1) {
      writeProjectPanelCache(`other-${index}:security`, cached(`unrelated-${index}`));
    }

    expect(readProjectPanelCache('fixture:security')).toBeUndefined();
    await act(async () => renderInRouter(<Panel projectId="fixture" panel="security" initialPayload={null} />));
    expect(transport).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-attempt="committed-after-mount"]')?.getAttribute('data-busy')).toBe('false');
    await act(async () => refresh.resolve(new Response('{}', { status: 400 })));
    expect(document.querySelector('[data-attempt="committed-after-mount"]')?.getAttribute('data-busy')).toBe('false');
  });

  it('returns to foreground loading after a failed Retry clears committed content but leaves stale cache', async () => {
    const first = deferredResponse();
    const retryResponse = deferredResponse();
    const refresh = deferredResponse();

    const transport = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(retryResponse.promise)
      .mockReturnValueOnce(refresh.promise);

    const { Panel } = wrapper(transport);
    writeProjectPanelCache('fixture:security', cached('stale'));
    await mount(<Panel projectId="fixture" panel="security" />);
    await act(async () => first.resolve(new Response('{}', { status: 400 })));
    await act(async () => document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    await act(async () => retryResponse.resolve(new Response('{}', { status: 400 })));
    expect(document.querySelector('[data-attempt="stale"]')).toBeNull();
    expect(readProjectPanelCache('fixture:security')?.payload.data.attempt).toBe('stale');
    await act(async () => renderInRouter(<Panel projectId="fixture" panel="security" initialPayload={null} />));
    expect(transport).toHaveBeenCalledTimes(3);
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(document.querySelector('[data-panel-content]')).toBeNull();
    await act(async () => refresh.resolve(loaded('recovered-after-clear')));
    expect(document.querySelector('[data-attempt="recovered-after-clear"]')?.getAttribute('data-busy')).toBe('false');
  });

  it('keeps a null initial payload cold when another consumer warms the cache after render', async () => {
    const response = deferredResponse();
    const transport = vi.fn<typeof fetch>(() => response.promise);
    const { Panel } = wrapper(transport);
    await mount(
      <SeedAfterRender cacheKey="fixture:security">
        <Panel projectId="fixture" panel="security" initialPayload={null} />
      </SeedAfterRender>,
    );
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(document.querySelector('[data-panel-content]')).toBeNull();
    await act(async () => response.resolve(loaded('fresh-after-null')));
    expect(document.querySelector('[data-attempt="fresh-after-null"]')?.getAttribute('data-busy')).toBe('false');
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('keeps the replacement latest-wins when the aborted transport ignores cancellation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const first = deferredResponse();
    const replacement = deferredResponse();
    const transport = vi.fn<typeof fetch>().mockReturnValueOnce(first.promise).mockReturnValueOnce(replacement.promise);
    const { Panel, slowLoadMs } = wrapper(transport);
    await mount(
      <SeedAfterRender cacheKey="fixture:security">
        <Panel projectId="fixture" panel="security" />
      </SeedAfterRender>,
    );
    await act(async () => vi.advanceTimersByTimeAsync(slowLoadMs));

    const retry = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'chat.copy.retry_9f5cd8a2',
    );
    expect(retry).toBeDefined();
    expect(retry?.disabled).toBe(false);
    await act(async () => retry!.click());
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(transport.mock.calls[1][1]?.signal?.aborted).toBe(false);
    await act(async () => replacement.resolve(loaded('replacement')));
    expect(document.querySelector('[data-attempt="replacement"]')?.getAttribute('data-busy')).toBe('false');
    await act(async () => first.resolve(loaded('obsolete-ignores-abort')));
    expect(document.querySelector('[data-attempt="replacement"]')?.getAttribute('data-busy')).toBe('false');
    expect(document.querySelector('[data-attempt="obsolete-ignores-abort"], [aria-busy="true"]')).toBeNull();
    expect(readProjectPanelCache('fixture:security')?.payload.data.attempt).toBe('replacement');
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['other', 'security', undefined],
    ['fixture', 'logs', undefined],
    ['fixture', 'security', 'other-workspace'],
  ])('keeps return navigation isolated from late %s/%s/%s results', async (projectId, panel, workspaceId) => {
    const first = deferredResponse();
    const other = deferredResponse();
    const transport = vi.fn<typeof fetch>().mockReturnValueOnce(first.promise).mockReturnValueOnce(other.promise);
    const { Panel } = wrapper(transport);
    const otherKey = `${projectId}:${panel}${workspaceId ? `:${workspaceId}` : ''}`;
    const initial = <Panel key="fixture:security" projectId="fixture" panel="security" />;
    await mount(<SeedAfterRender cacheKey="fixture:security">{initial}</SeedAfterRender>);
    await act(async () =>
      renderInRouter(<Panel key={otherKey} projectId={projectId} panel={panel} requestedWorkspaceId={workspaceId} />),
    );
    expect(String(transport.mock.calls[1][0])).toBe(
      `/api/projects/${projectId}/ide-panel/${panel}${workspaceId ? `?workspaceId=${workspaceId}` : ''}`,
    );
    await act(async () => renderInRouter(initial));
    expect(transport).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-attempt="other-consumer"]')?.getAttribute('data-busy')).toBe('false');
    await act(async () => first.resolve(loaded('returned-first-scope')));
    expect(document.querySelector('[data-attempt="returned-first-scope"]')?.getAttribute('data-busy')).toBe('false');
    await act(async () => other.resolve(loaded('abandoned-other-scope')));
    expect(document.querySelector('[data-attempt="abandoned-other-scope"], [aria-busy="true"]')).toBeNull();
    expect(readProjectPanelCache('fixture:security')?.payload.data.attempt).toBe('returned-first-scope');
    expect(readProjectPanelCache(otherKey)?.payload.data.attempt).toBe('abandoned-other-scope');
    expect(transport).toHaveBeenCalledTimes(2);
  });
});

describe('collaborators lifecycle', () => {
  const source = declarations('components/chat/BaseChat.tsx', ['presenceStateLabel']);
  const label = new Function(ts.transpileModule(source, {}).outputText + '\nreturn presenceStateLabel;')();

  it.each([
    ['read-only', 'lecture seule', 'read-only'],
    ['pair-programming', 'programmation en binôme', 'pair programming'],
    ['offline', 'hors ligne', 'offline'],
    ['custom', 'custom', 'custom'],
  ])('renders reported presence %s in both languages', (value, fr, en) => {
    expect(label((key: BaseChatAstKey) => baseChatAstFr[key], value, 'online')).toBe(fr);
    expect(label((key: BaseChatAstKey) => baseChatAstEn[key], value, 'online')).toBe(en);
  });

  it.each([
    [undefined, 'unknown'],
    ['idle', 'unknown'],
    ['closed', 'offline'],
    ['connecting', 'connecting'],
    ['reconnecting', 'reconnecting'],
    ['error', 'offline'],
    ['connected', 'live'],
  ])('labels presence %s only from the reported client state', (status, expected) => {
    const label = new Function('realtime', 't', `return ${realtimeExpression}`);
    expect(label({ status }, translate)).toBe(`baseChatAst.status.${expected}`);
  });

  const failure = { status: 'error', data: null, error: { code: 'PANEL_NOT_FOUND', retryable: false } };
  const success = { status: 'ok', data: { attempt: 'loaded', collaborators: [] } };

  it.each([404, 200])('keeps a failed read (%i) out of the roster until explicit recovery', async (status) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(failure, { status }))
      .mockResolvedValueOnce(Response.json(success));

    const { Panel } = wrapper(fetcher);
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => renderInRouter(<Panel projectId="fixture" panel="collaborators" />));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe('/api/projects/fixture/ide-panel/collaborators');
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(document.querySelector('[data-panel-content], [data-empty]')).toBeNull();
    await act(async () => document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    expect(document.querySelector('[data-attempt="loaded"]')).not.toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it.each(['error', 'connecting', 'connected'])(
    'retains an earlier %s snapshot through opening and polling',
    async (status) => {
      vi.useFakeTimers();

      const fetcher = vi.fn<typeof fetch>(async () => Response.json(success));
      const { Panel } = wrapper(fetcher, { status });
      root = createRoot(document.body.appendChild(document.createElement('div')));
      await act(async () => renderInRouter(<Panel projectId="fixture" panel="collaborators" />));

      const current = () => document.querySelector('[data-panel-content]')?.getAttribute('data-realtime');
      expect(current()).toBe(status);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(projectPanelRefreshIntervalMs('collaborators'));
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(current()).toBe(status);
    },
  );
});

describe('Extensions panel availability', () => {
  it.each([503, 200])('keeps failed data out of the marketplace until Retry succeeds (HTTP %i)', async (status) => {
    let recovered = false;

    const { Panel } = wrapper(async () =>
      Response.json(
        recovered
          ? { status: 'ok', data: { attempt: 'recovered' } }
          : { status: 'error', error: { code: 'PANEL_REQUEST_FAILED' }, data: null },
        { status: recovered ? 200 : status },
      ),
    );

    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => renderInRouter(<Panel projectId="fixture" panel="extensions" />));
    await until(() => Boolean(document.querySelector('[role="alert"]')), 4500);
    expect(document.querySelector('[data-panel-content], [data-empty]')).toBeNull();

    recovered = true;
    await act(async () => document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    expect(document.querySelector('[data-attempt="recovered"]')).not.toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
});

describe('Extensions readback', () => {
  it('replaces a pending opening GET after install and ignores its late response', async () => {
    const reply = (attempt: string) => Response.json({ status: 'ok', data: { attempt } });

    let finishOpening!: (response: Response) => void;

    const opening = new Promise<Response>((resolve) => {
      finishOpening = resolve;
    });
    const transport = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(opening)
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(reply('installed'));

    const { Panel } = wrapper(transport);
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root')!);
    await act(async () => {
      renderInRouter(
        <Panel projectId="demo" panel="extensions" initialPayload={{ status: 'ok', data: { attempt: 'old' } }} />,
      );
    });
    await until(() => transport.mock.calls.length === 1);
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-test-install]')!.click();
    });
    await act(async () => {
      finishOpening(reply('stale'));
    });
    expect(transport).toHaveBeenCalledTimes(3);
    expect(transport.mock.calls[1][1]?.method).toBe('POST');
    expect(transport.mock.calls[2][1]?.cache).toBe('no-store');
    await until(() => Boolean(document.querySelector('[data-attempt="installed"]')));
    expect(readProjectPanelCache('demo:extensions')?.payload).toMatchObject({ data: { attempt: 'installed' } });
  });
});
