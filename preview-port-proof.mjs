// Run with node preview-port-proof.mjs. Only synthetic loopback origins.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { WebSocketServer } from 'ws';

const client = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {Preview} from './app/components/workbench/Preview';
import {useStore} from '@nanostores/react';
import {PreviewRuntimeBadge} from './app/components/workbench/PreviewRuntimeBadge';
import {PreviewRecoveryProvider} from './app/components/workbench/PreviewRecovery';
import i18next from 'i18next';
import {initReactI18next} from 'react-i18next';
import {chatFr,chatEn} from './app/lib/i18n/catalogs/chat';
import {baseChatAstFr,baseChatAstEn} from './app/lib/i18n/catalogs/base-chat-ast';
const language=navigator.language.startsWith('fr')?'fr':'en';
i18next.use(initReactI18next).init({lng:language,initImmediate:false,keySeparator:false,interpolation:{prefix:'{',suffix:'}'},resources:{
fr:{translation:{...chatFr,...baseChatAstFr}},en:{translation:{...chatEn,...baseChatAstEn}}}});
function Host({projectId}) {
  const previews=useStore(store.previews);
  const stopped=useStore(workbenchStore.previewStoppedByUser);
  return <PreviewRecoveryProvider scope={projectId} state={workbenchStore.previewServerState}>
    <Preview projectId={projectId} autoStart={false} setSelectedElement={()=>{}}/>
    <PreviewRuntimeBadge projectId={projectId} language={language} previews={previews}
      stopped={stopped} workspaceLoading={false} previewServerState={{status:'running'}}
      isRuntimeReallyRunning={!stopped} runtimeStatusSummary="Runtime" runtimeDevServerSummary="Dev"
      onClick={()=>{}}/>
  </PreviewRecoveryProvider>;
}
import {workbenchStore, store, adapter} from '~/lib/stores/workbench';
const root = createRoot(document.querySelector('main'));
window.renderProject = projectId => root.render(<Host projectId={projectId}/>);
window.openProject = async projectId => {
  store.setRuntime(adapter(projectId));
  window.renderProject(projectId);
  await store.refreshPorts();
};

window.openProject('alpha');
`;
const stubs = {
  '~/lib/stores/workbench': `
import {atom} from 'nanostores';
import {PreviewsStore} from './app/lib/stores/previews';
import {RemoteKubernetesRuntimeAdapter} from './packages/runtime-remote/src/index';
export const adapter=workspaceId=>new RemoteKubernetesRuntimeAdapter({baseUrl:location.origin+'/api/runtime',workspaceId});
export const store=new PreviewsStore(adapter('alpha'));
export const workbenchStore={
  previews:store.previews, previewStoppedByUser:atom(false), previewServerState:atom({status:'idle'}),
  workspaceLoading:atom(false), workspaceLogs:atom([]), workspaceError:atom(), files:atom({}),
  workspaceStatus:atom({status:'RUNNING'}), isPreviewServerStarting:()=>false,refreshRuntimePorts:()=>store.refreshPorts()
};`,
  '~/utils/constants': "export const WORK_DIR='/home/project'",
  '~/utils/fileUtils': 'export const generateId=()=>crypto.randomUUID()',
};
const bundle = await build({
  stdin: { contents: client, loader: 'tsx', resolveDir: process.cwd() },
  bundle: true,
  write: false,
  jsx: 'automatic',
  define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
  loader: { '.scss': 'empty', '.css': 'empty' },
  plugins: [
    {
      name: 'host',
      setup(api) {
        api.onResolve({ filter: /.*/ }, ({ path }) =>
          Object.hasOwn(stubs, path) ? { path, namespace: 'host' } : undefined,
        );
        api.onLoad({ filter: /.*/, namespace: 'host' }, ({ path }) => ({
          contents: stubs[path],
          resolveDir: process.cwd(),
        }));
      },
    },
  ],
});

const servers = [];

async function listen(handler, port = 0) {
  const server = createServer(handler);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  servers.push(server);

  return server;
}

const origin = (server) => 'http://127.0.0.1:' + server.address().port;

const launch = (name, port) =>
  listen((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>' + name + '</h1>'), port);

const apps = new Map();
const memory = new Map();
const ports = { alpha: [4166] };
const report = async (id, port) => {
  const app = apps.get(id + port);
  const ready = !!app && (await fetch(origin(app))).ok;

  return { type: 'open', port, ready, serving: ready, url: origin(proxy) + '/frame/' + id + '/' + port };
};
const proxy = await listen(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const [, kind, id, port] = url.pathname.split('/');

  if (kind === 'frame') {
    const app = apps.get(id + port);

    if (!app) {
      return res.writeHead(502).end('not serving');
    }

    return res.writeHead(200, { 'content-type': 'text/html' }).end(await (await fetch(origin(app))).text());
  }

  if (kind === 'client.js') {
    return res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle.outputFiles[0].contents);
  }

  if (kind === '') {
    return res.writeHead(200, { 'content-type': 'text/html' }).end('<main></main><script src="/client.js"></script>');
  }

  const workspace = url.pathname.match(/workspaces\/(alpha|beta)\/ports$/)?.[1];
  const project = url.pathname.match(/projects\/(alpha|beta)\/ide-state$/)?.[1];
  res.setHeader('content-type', 'application/json');

  if (workspace) {
    return res.end(JSON.stringify(await Promise.all(ports[workspace].map((p) => report(workspace, p)))));
  }

  if (project) {
    if (req.method === 'PUT') {
      let body = '';

      for await (const chunk of req) {
        body += chunk;
      }
      memory.set(project, JSON.parse(body).state);
    }

    return res.end(
      JSON.stringify({ ideState: { state: memory.get(project) ?? { ui: { previewIndex: 0 } }, version: 1 } }),
    );
  }

  return res.writeHead(404).end('{}');
});

const sockets = new WebSocketServer({ server: proxy });
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' });

try {
  const app = await launch('alpha app', 4166);
  apps.set('alpha4166', app);
  const second = await launch('other app');
  const port = second.address().port;
  apps.set('alpha' + port, second);
  ports.alpha.push(port);
  for (const locale of ['fr-FR', 'en-US']) {
    for (const width of [390, 1440]) {
      const page = await browser.newPage({
        viewport: { width, height: 850 },
        isMobile: width === 390,
        hasTouch: width === 390,
        locale,
      });
      await page.route('**/*', (route) =>
        new URL(route.request().url()).origin === origin(proxy) ? route.continue() : route.abort(),
      );

      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.setDefaultTimeout(4500);

      const frame = page.frameLocator('[data-testid=preview-iframe]');
      const label = page.locator('.bolt-preview-port-label');
      const badge = page.locator('.bolt-project-statusbar-runtime');

      const checkBadge = async (port) => {
        await page.waitForTimeout(100);

        const french = locale === 'fr-FR';
        const title = french ? "Ouvrir l'aperçu" : 'Open preview';
        const running = french ? 'Exécuté sur' : 'Running on';
        assert.equal(await badge.getAttribute('title'), `${title} | Runtime | Port ${port} | Dev`);
        assert.equal(await badge.getAttribute('aria-label'), `${running} Port ${port}`);
        assert.deepEqual((await badge.innerText()).match(/\d+/g), [String(port)]);
        assert.equal(await label.textContent(), String(port));
      };
      await page.goto(origin(proxy));
      await label.waitFor({ state: 'attached' });
      const initial = Number(await label.textContent());
      assert.ok(initial === 4166 || initial === port);
      await frame.getByText(initial === 4166 ? 'alpha app' : 'other app').waitFor();
      await checkBadge(initial);
      if (initial !== 4166) {
        await page.locator('.bolt-preview-port-button').click();
        await page.getByRole('dialog').getByText('4166', { exact: true }).click();
      }
      await frame.getByText('alpha app').waitFor();
      assert.equal(await label.textContent(), '4166');

      await checkBadge(4166);

      await page.locator('.bolt-preview-port-button').click();
      await page.getByRole('dialog').getByText(String(port), { exact: true }).click();
      await frame.getByText('other app').waitFor();
      await checkBadge(port);
      for (const viewport of [
        { width: 850, height: 390 },
        { width, height: 850 },
      ]) {
        await page.setViewportSize(viewport);
        await frame.getByText('other app').waitFor();
        assert.equal(await label.textContent(), String(port));
        await checkBadge(port);
      }
      await page.locator('.bolt-preview-port-button').click();
      await page.getByRole('dialog').getByText('4166', { exact: true }).click();
      await frame.getByText('alpha app').waitFor();
      await checkBadge(4166);
      await page.waitForTimeout(800);
      await frame.getByText('alpha app').waitFor();
      await checkBadge(4166);
      console.log(locale, width, initial, 'selection, rotation and return OK');
      assert.deepEqual(errors, []);
      await page.close();
      memory.clear();
    }
  }
} finally {
  await browser.close();
  sockets.close();

  for (const server of servers) {
    server.close();
  }
}
