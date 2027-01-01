/*
 * Run with node preview-port-proof.mjs [same|cross|focus|opaque|stale|early|cold|stable|visible|down|project] [fr-FR|en-US] [390|1440].
 * Only synthetic loopback origins. Each recovery scenario observes 22.5s after the probe.
 */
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
import {idePanelsFr,idePanelsEn} from './app/lib/i18n/catalogs/ide-panels';
import {chatFr,chatEn} from './app/lib/i18n/catalogs/chat';
import {baseChatAstFr,baseChatAstEn} from './app/lib/i18n/catalogs/base-chat-ast';
const language=navigator.language.startsWith('fr')?'fr':'en';
i18next.use(initReactI18next).init({lng:language,initImmediate:false,keySeparator:false,interpolation:{prefix:'{',suffix:'}'},resources:{
fr:{translation:{...idePanelsFr,...chatFr,...baseChatAstFr}},en:{translation:{...idePanelsEn,...chatEn,...baseChatAstEn}}}});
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

window.refreshPorts=()=>store.refreshPorts();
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
const scenario = process.argv[2];

const interactive = scenario === 'same' || scenario === 'cross';
const early = scenario === 'early';

let pendingResponse;

const sameOrigin = early || scenario === 'same' || scenario === 'stale' || scenario === 'focus';
const frameUrl = () => (sameOrigin ? origin(proxy) + '/document' : origin(upstream) + '/');

let recovered = false;
let offline = false;

const responses = [];
const probes = [];

const serveDocument = (req, res) => {
  const ok = !offline && (interactive || recovered || scenario === 'stable' || scenario === 'visible');

  const beacon =
    scenario === 'visible' ? '<script>parent.postMessage({type:"PREVIEW_CONTENT_VISIBLE"},"*")</script>' : '';
  res.writeHead(ok ? 200 : 502, { 'content-type': 'text/html', 'cache-control': 'no-store' });

  if (early && !ok && req.url === '/document') {
    res.write('<h1>Unavailable</h1>');
    pendingResponse = res;

    return;
  }

  res.end(
    ok ? '<h1>Recovered</h1><button onclick="this.textContent++">122</button><input>' + beacon : '<h1>Unavailable</h1>',
  );
};

const upstream = await listen(serveDocument);

const ports = { alpha: [4166], beta: [4166] };

const report = async (id, port) => {
  if (scenario && port === 4166) {
    const probe = await fetch(origin(upstream));
    probes.push(probe.status);

    return {
      type: 'open',
      port,
      ready: probe.ok && (recovered || scenario === 'stable'),
      serving: !offline && (scenario !== 'cold' || probe.ok),
      url: frameUrl(),
    };
  }

  const app = apps.get(id + port);
  const ready = !!app && (await fetch(origin(app))).ok;

  return { type: 'open', port, ready, serving: ready, url: origin(proxy) + '/frame/' + id + '/' + port };
};
const proxy = await listen(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const [, kind, id, port] = url.pathname.split('/');

  if (kind === 'document') {
    return serveDocument(req, res);
  }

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

async function checkRecovery() {
  const locale = process.argv[3] || 'fr-FR';
  const width = Number(process.argv[4] || 390);
  const page = await browser.newPage({ locale, viewport: { width, height: 850 }, isMobile: width === 390 });
  await page.route('**/*', (route) =>
    [origin(proxy), origin(upstream)].includes(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort(),
  );
  page.on('response', (r) => {
    if (r.url() === frameUrl() && r.request().isNavigationRequest()) {
      responses.push(r.status());
    }
  });
  page.setDefaultTimeout(15000);

  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(origin(proxy), { waitUntil: early ? 'domcontentloaded' : 'load' });

  const body = page.frameLocator('[data-testid=preview-iframe]').locator('h1');
  await body.waitFor();
  await page.getByTitle(locale === 'fr-FR' ? 'Journaux de la webview' : 'Webview logs').click();

  const logs = page.getByRole('region', { name: locale === 'fr-FR' ? 'Journaux de l’aperçu' : 'Preview logs' });
  console.log(scenario, locale, width, await body.innerText(), await logs.innerText(), responses, probes);

  const initial = await logs.innerText();

  if (!early && scenario !== 'cold') {
    assert.ok(initial.includes(locale === 'fr-FR' ? 'Contenu non vérifié' : 'Content unverified'));
  }

  console.log(
    await page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .filter((e) => e.initiatorType === 'iframe')
        .map((e) => [e.name, e.responseStatus]),
    ),
  );

  const frame = page.frameLocator('[data-testid=preview-iframe]');

  if (interactive) {
    await frame.locator('button').click();
    await frame.locator('input').pressSequentially('draft123');
    assert.ok(await page.evaluate(() => document.activeElement === document.querySelector('iframe')));
  }

  if (scenario === 'focus') {
    await body.click();
    assert.ok(await page.evaluate(() => document.activeElement === document.querySelector('iframe')));
    await page.getByTitle(locale === 'fr-FR' ? 'Actualiser l’aperçu' : 'Refresh preview').focus();
  }

  recovered = scenario !== 'down';

  if (scenario === 'project') {
    await page.evaluate(() => window.openProject('beta'));
  } else {
    await page.evaluate(() => window.refreshPorts());
  }

  await page.waitForTimeout(500);

  if (early) {
    assert.deepEqual(responses, [502]);
    assert.equal(probes.at(-1), 200);
    assert.ok(pendingResponse && !pendingResponse.writableEnded);
    pendingResponse.end();
  }

  if (interactive) {
    assert.equal(await frame.locator('input').inputValue(), 'draft123');
    assert.equal(await frame.locator('button').innerText(), '123');
  }

  if (interactive) {
    await page.getByTitle(locale === 'fr-FR' ? 'Actualiser l’aperçu' : 'Refresh preview').focus();
    offline = true;
    recovered = false;
    await page.evaluate(() => window.refreshPorts());
  }

  await page.waitForTimeout(22000);

  if (interactive) {
    offline = false;
    recovered = true;
    await page.evaluate(() => window.refreshPorts());
    await page.waitForTimeout(500);
    assert.equal(await frame.locator('input').inputValue(), 'draft123');
    assert.equal(await frame.locator('button').innerText(), '123');
  }

  if (scenario === 'opaque' || scenario === 'focus') {
    assert.deepEqual(responses, [502]);
    await page.getByTitle(locale === 'fr-FR' ? 'Actualiser l’aperçu' : 'Refresh preview').click();
    await frame.getByText('Recovered').waitFor();
  }

  if (interactive) {
    assert.ok(probes.includes(502));
  }

  const final = await logs.innerText();
  console.log(scenario, locale, width, await body.innerText(), final, responses, probes);

  const stable = interactive || scenario === 'stable' || scenario === 'visible';
  assert.deepEqual(responses, stable ? [200] : scenario === 'down' ? [502] : [502, 200]);
  assert.equal(await body.innerText(), scenario === 'down' ? 'Unavailable' : 'Recovered');
  assert.equal(probes.at(-1), scenario === 'down' ? 502 : 200);
  assert.deepEqual(errors, []);
  assert.doesNotMatch(initial + final, /Page d’aperçu chargée|Preview page loaded/);
}

async function checkPorts() {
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
      page.setDefaultTimeout(15000);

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
}

try {
  if (scenario) {
    await checkRecovery();
  } else {
    await checkPorts();
  }
} finally {
  await browser.close();
  sockets.close();

  for (const server of servers) {
    server.close();
  }
}
