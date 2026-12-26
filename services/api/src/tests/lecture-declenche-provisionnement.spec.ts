import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';

import { buildApiApp } from '../app.js';
import { TestApiStore } from './test-api-store.js';

/**
 * UNE LECTURE SUR UN ESPACE ÉTEINT DOIT DEMANDER SON DÉMARRAGE.
 *
 * Le défaut (BUG-RUNTIME-425-001) : seule l'ÉCRITURE provisionnait. Une lecture
 * constatait l'agent injoignable, rendait `425`, et personne ne démarrait rien —
 * donc la lecture suivante rendait `425` à son tour, indéfiniment. Mesuré le
 * 2026-09-05 sur le banc d'audit : 23 lectures, 24 réponses `425`, ZÉRO appel de
 * démarrage en six heures.
 *
 * Ces cas ne lisent pas la source. Ils font tourner la vraie API contre un faux
 * manager qui COMPTE les `/workspaces/start` reçus, et un agent qui refuse la
 * connexion. Chaque condition est cassée séparément — un seul test qui les
 * couvrirait toutes passerait au vert en n'en tenant qu'une.
 */

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function demarrerFauxRuntime(
  panne: 'connexion-refusee' | 'nom-introuvable' | 'agent-injoignable-reserve' = 'connexion-refusee',
) {
  /* Le mode réservé coupe la connexion tout en gardant la propriété du port. */
  let agentReady = false;
  const agent = createServer((request, response) => {
    if (agentReady) {
      response.setHeader('content-type', 'application/json');
      response.end(request.url?.startsWith('/files/') ? '[]' : '{}');
      return;
    }
    if (panne === 'agent-injoignable-reserve') {
      request.socket.destroy();
      return;
    }

    response.writeHead(503).end('{}');
  });
  await new Promise<void>((resolve) => agent.listen(0, '127.0.0.1', resolve));

  const agentPort = (agent.address() as { port: number }).port;

  if (panne !== 'agent-injoignable-reserve') {
    await new Promise<void>((resolve) => agent.close(() => resolve()));
  }

  const demarragesRecus: string[] = [];

  let manageurEnPanne = false;
  let observedWorkspace = { projectId: '', orgId: '', status: 'STOPPED', updatedAt: new Date().toISOString() };
  const observations: string[] = [];
  let silentObservation: 'headers' | 'body' | undefined;
  let observationAt = Number.NaN;
  let startAt = Number.NaN;
  let retenirEchecs = false;

  const echecsEnAttente: Array<() => void> = [];

  let onStart: (() => Promise<void>) | undefined;
  let lastStartId: string | undefined;
  let reportStart = false;
  let dropStop = false;
  let dropStart = false;
  let stopCalls = 0;
  let observationBarrier: (() => Promise<void>) | undefined;
  let onStop: (() => Promise<void>) | undefined;

  const manager = createServer(async (request, response) => {
    const chemin = new URL(request.url ?? '/', 'http://manager.local').pathname;

    response.setHeader('content-type', 'application/json');

    if (chemin.endsWith('/stop')) {
      stopCalls++;
      if (dropStop) {
        lastStartId = request.headers['x-workspace-stop-id'] as string;
        request.socket.destroy();
        return;
      }
    }

    const observation = {
      ...observedWorkspace,
      completedLifecycleRequestId: reportStart ? lastStartId : undefined,
      id: chemin.split('/').pop(),
    };
    if (observationBarrier && chemin.startsWith('/v2/workspaces/')) {
      const wait = observationBarrier;
      observationBarrier = undefined;
      await wait();
    }
    if (onStop && chemin.endsWith('/stop')) {
      void onStop().then(() => response.end('{}'));
      return;
    }

    if (chemin === '/workspaces/start') {
      lastStartId = request.headers['x-workspace-start-id'] as string | undefined;
      startAt = performance.now();
      demarragesRecus.push(chemin);

      if (dropStart) {
        request.socket.destroy();
        return;
      }

      if (manageurEnPanne) {
        const repondre = () => response.writeHead(500).end(JSON.stringify({ error: 'manager indisponible' }));

        if (retenirEchecs) {
          echecsEnAttente.push(repondre);
        } else {
          repondre();
        }

        return;
      }

      if (onStart) {
        void onStart().then(() => response.end(JSON.stringify({ status: 'RUNNING' })));
        return;
      }

      response.end(JSON.stringify({ status: 'RUNNING' }));

      return;
    }

    if (silentObservation && chemin.startsWith('/v2/workspaces/')) {
      observationAt = performance.now();
      if (silentObservation === 'body') {
        response.flushHeaders();
      }
      // Bound the fixture even if the client stops enforcing its own deadline.
      const fallback = setTimeout(() => response.end('{}'), 8_000);
      response.once('close', () => clearTimeout(fallback));
      return;
    }

    if (!chemin.endsWith('/agent-token')) {
      observations.push(chemin);
    }

    response.end(
      JSON.stringify(
        chemin.endsWith('/agent-token')
          ? { token: 'jeton-test' }
          : observation,
      ),
    );
  });

  await new Promise<void>((resolve) => manager.listen(0, '127.0.0.1', resolve));

  const precedent = {
    manager: process.env.WORKSPACE_MANAGER_URL,
    agent: process.env.WORKSPACE_AGENT_URL_TEMPLATE,
  };

  process.env.WORKSPACE_MANAGER_URL = `http://127.0.0.1:${(manager.address() as { port: number }).port}`;

  /*
   * DEUX PANNES DISTINCTES, deux branches distinctes du code :
   *  - port fermé  -> ECONNREFUSED -> branche « agent injoignable » (502) ;
   *  - `.invalid`  -> ENOTFOUND    -> branche `isWorkspaceDnsNotResolvedYet` (425).
   * Le TLD `.invalid` est réservé par la RFC 2606 : il ne résout jamais, sur
   * aucun réseau. Sans ce second cas, la branche DNS n'était couverte par aucun
   * test — vérifié : la neutraliser laissait les quatre premiers cas au vert.
   */
  process.env.WORKSPACE_AGENT_URL_TEMPLATE =
    panne === 'nom-introuvable' ? 'http://workspace-ws-inexistant.invalid' : `http://127.0.0.1:${agentPort}`;

  return {
    demarragesRecus,
    observations,
    loseStartResponse() { dropStart = true; },
    loseStopResponse() { dropStop = true; },
    stopCount() { return stopCalls; },
    holdObservationOnce(wait: () => Promise<void>) { observationBarrier = wait; },
    reportCompletedStart() { reportStart = true; },
    agentStarted() {
      agentReady = true;
    },
    holdStart(handler: () => Promise<void>) {
      onStart = handler;
    },
    holdStop(handler: () => Promise<void>) {
      onStop = handler;
    },
    silenceObservation(phase: 'headers' | 'body') {
      silentObservation = phase;
    },
    fallbackMs: () => startAt - observationAt,
    setWorkspaceObservation(projectId: string, orgId: string, status: string, updatedAt: string) {
      observedWorkspace = { projectId, orgId, status, updatedAt };
    },
    tomberEnPanne() {
      manageurEnPanne = true;
    },
    retenirEchecs() {
      retenirEchecs = true;
    },
    libererEchecs() {
      for (const repondre of echecsEnAttente.splice(0)) {
        repondre();
      }
    },
    async close() {
      retenirEchecs = false;

      for (const repondre of echecsEnAttente.splice(0)) {
        repondre();
      }
      process.env.WORKSPACE_MANAGER_URL = precedent.manager;
      process.env.WORKSPACE_AGENT_URL_TEMPLATE = precedent.agent;

      if (agent.listening) {
        await new Promise<void>((resolve) => agent.close(() => resolve()));
      }

      await new Promise<void>((resolve) => (manager as Server).close(() => resolve()));
    },
  };
}

async function preparer(initialStatus: 'STARTING' | 'STOPPED' = 'STOPPED') {
  const store = new TestApiStore();
  const app = await buildApiApp({ store });

  const auth = await app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: {
      email: `lecture-425-${Math.random().toString(36).slice(2, 10)}@example.com`,
      password: 'password123',
      name: 'Lecture 425',
      organizationName: 'Lecture 425 Org',
    },
  });

  expect(auth.statusCode).toBe(201);

  const token = auth.json().token as string;
  const organizationId = auth.json().organization.id as string;

  const project = await app.inject({
    method: 'POST',
    url: `/orgs/${organizationId}/projects`,
    headers: { authorization: `Bearer ${token}` },
    payload: { name: 'Lecture 425 Project' },
  });

  expect(project.statusCode).toBe(201);

  const workspace = await store.createWorkspace({
    projectId: project.json().project.id as string,
    name: 'lecture-425',
    runtimeMode: 'remote-kubernetes',
  });

  await store.updateWorkspaceStatus({ workspaceId: workspace.id, status: initialStatus });

  const lireArbre = async () =>
    app.inject({
      method: 'GET',
      url: `/api/runtime/workspaces/${workspace.id}/files/read?path=tree`,
      headers: { authorization: `Bearer ${token}` },
    });

  /*
   * BUG-CREATE-006 — LA route que le rapport nomme, et qui n'était pas exercée.
   * `/files?path=.` et `/files/read?path=tree` sont DEUX handlers distincts
   * (`services/api/src/app.ts`) : couvrir l'un ne dit rien de l'autre, et c'est
   * le premier que l'IDE appelle à l'ouverture.
   */
  const listerRacine = async () =>
    app.inject({
      method: 'GET',
      url: `/api/runtime/workspaces/${workspace.id}/files?path=.`,
      headers: { authorization: `Bearer ${token}` },
    });

  const demarrer = () =>
    app.inject({
      method: 'POST',
      url: '/api/runtime/workspaces',
      headers: { authorization: `Bearer ${token}` },
      payload: { projectId: workspace.projectId, workspaceId: workspace.id },
    });
  return {
    app,
    store,
    token,
    workspace,
    lireArbre,
    listerRacine,
    demarrer,
    projectId: workspace.projectId,
    organizationId,
  };
}

/** Laisse partir le déclenchement en arrière-plan avant d'observer le manager. */
const laisserRespirer = () => new Promise((resolve) => setTimeout(resolve, 250));

let fermetures: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(fermetures.map((f) => f()));
  fermetures = [];
});

describe('une lecture sur un espace de travail éteint demande son démarrage', () => {
  it('ne réveille pas un workspace explicitement arrêté depuis un autre serveur API', async () => {
    const runtime = await demarrerFauxRuntime('agent-injoignable-reserve');
    const { app, store, token, workspace, demarrer } = await preparer();
    const second = await buildApiApp({ store });
    fermetures.push(
      () => runtime.close(),
      () => app.close(),
      () => second.close(),
    );
    const headers = { authorization: `Bearer ${token}` };
    const url = `/api/runtime/workspaces/${workspace.id}`;
    expect((await app.inject({ method: 'POST', url: url + '/stop', headers })).statusCode).toBe(204);
    const replies = await Promise.all(
      ['files?path=.', 'processes', 'ports'].map((path) =>
        second.inject({ method: 'GET', url: url + '/' + path, headers }),
      ),
    );
    expect(replies.map((reply) => reply.statusCode)).toEqual([502, 200, 200]);
    await laisserRespirer();
    expect(runtime.demarragesRecus).toHaveLength(0);
    expect((await demarrer()).statusCode).toBe(200);
    expect(runtime.demarragesRecus).toHaveLength(1);
  });

  it('refuse Run et ignore la lecture pendant un Stop en cours sur une autre API', async () => {
    const runtime = await demarrerFauxRuntime('agent-injoignable-reserve');
    const { app, store, workspace, token, demarrer } = await preparer();
    const other = await buildApiApp({ store });
    fermetures.push(
      () => runtime.close(),
      () => app.close(),
      () => other.close(),
    );
    const entered = signal();
    const release = signal();
    runtime.holdStop(() => {
      entered.resolve();
      return release.promise;
    });
    const headers = { authorization: `Bearer ${token}` };
    const url = `/api/runtime/workspaces/${workspace.id}`;
    const stopping = other.inject({ method: 'POST', url: url + '/stop', headers }).then((res) => res.statusCode);
    try {
      await entered.promise;
      expect((await demarrer()).statusCode).toBe(409);
      expect((await app.inject({ method: 'GET', url: url + '/files?path=.', headers })).statusCode).toBe(502);
      expect(runtime.demarragesRecus).toHaveLength(0);
    } finally {
      release.resolve();
      await stopping;
    }
    expect(await stopping).toBe(204);
    expect((await demarrer()).statusCode).toBe(200);
    expect(runtime.demarragesRecus).toHaveLength(1);
  });

  it('ne confirme pas Stop pendant un Run déjà reçu par le manager', async () => {
    const runtime = await demarrerFauxRuntime('agent-injoignable-reserve');
    const { app, store, workspace, token, demarrer } = await preparer();
    const other = await buildApiApp({ store });
    fermetures.push(
      () => runtime.close(),
      () => app.close(),
      () => other.close(),
    );
    const entered = signal();
    const release = signal();
    runtime.holdStart(() => {
      entered.resolve();
      return release.promise;
    });
    const stop = () =>
      other.inject({
        method: 'POST',
        url: `/api/runtime/workspaces/${workspace.id}/stop`,
        headers: { authorization: `Bearer ${token}` },
      });
    const run = demarrer().then((response) => response.statusCode);
    try {
      await entered.promise;
      expect((await stop()).statusCode).toBe(409);
    } finally {
      runtime.agentStarted();
      release.resolve();
      await run;
    }
    expect(await run).toBe(200);
    expect((await stop()).statusCode).toBe(204);
    expect(runtime.demarragesRecus).toHaveLength(1);
  });

  it('ne confirme pas un Stop lorsque le manager a reçu Run mais rendu 500', async () => {
    const runtime = await demarrerFauxRuntime();
    const { app, store, workspace, token, demarrer } = await preparer();
    fermetures.push(
      () => runtime.close(),
      () => app.close(),
    );
    runtime.tomberEnPanne();
    expect((await demarrer()).statusCode).toBe(200);
    expect(runtime.demarragesRecus).toHaveLength(1);
    const state = await store.getWorkspace(workspace.id);
    expect(state?.runtimeAdmissionRequests).toHaveLength(1);
    const response = await app.inject({
      method: 'POST',
      url: `/api/runtime/workspaces/${workspace.id}/stop`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('WORKSPACE_TRANSITION_IN_PROGRESS');
  });

  it('réconcilie uniquement le Run acquitté par le manager après perte de réponse, sur deux API', async () => {
    const runtime = await demarrerFauxRuntime();
    const { app, store, workspace, token, organizationId, demarrer } = await preparer();
    const second = await buildApiApp({ store });
    fermetures.push(() => runtime.close(), () => app.close(), () => second.close());
    runtime.loseStartResponse();
    await demarrer();
    const headers = { authorization: `Bearer ${token}` };
    const stop = () => second.inject({ method: 'POST', url: `/api/runtime/workspaces/${workspace.id}/stop`, headers });
    expect((await stop()).statusCode).toBe(409);
    runtime.setWorkspaceObservation(workspace.projectId, organizationId, 'RUNNING', new Date().toISOString());
    expect((await stop()).statusCode).toBe(409);
    runtime.reportCompletedStart();
    runtime.setWorkspaceObservation(workspace.projectId, 'other-org', 'RUNNING', new Date().toISOString());
    expect((await stop()).statusCode).toBe(409);
    runtime.setWorkspaceObservation(workspace.projectId, organizationId, 'RUNNING', new Date().toISOString());
    expect((await stop()).statusCode).toBe(204);
    expect((await store.getWorkspace(workspace.id))?.runtimeAdmissionRequests).toEqual([]);
    expect(runtime.demarragesRecus).toHaveLength(1);
  });

  it('ne rejoue pas Stop après perte de réponse et préserve un Run plus récent', async () => {
    const runtime = await demarrerFauxRuntime('agent-injoignable-reserve');
    const { app, store, workspace, token, organizationId, demarrer } = await preparer();
    const second = await buildApiApp({ store });
    fermetures.push(() => runtime.close(), () => app.close(), () => second.close());
    runtime.loseStopResponse();
    const stop = (api: typeof app) => api.inject({ method: 'POST',
      url: `/api/runtime/workspaces/${workspace.id}/stop`, headers: { authorization: `Bearer ${token}` } });
    expect((await stop(app)).statusCode).toBe(502);
    runtime.setWorkspaceObservation(workspace.projectId, organizationId, 'STOPPED', new Date().toISOString());
    expect((await stop(second)).statusCode).toBe(409);
    runtime.reportCompletedStart();
    const entered = signal();
    const release = signal();
    runtime.holdObservationOnce(() => { entered.resolve(); return release.promise; });
    const stale = stop(app).then((result) => result.statusCode);
    try {
      await entered.promise;
      expect((await stop(second)).statusCode).toBe(204);
      runtime.agentStarted();
      expect((await demarrer()).statusCode).toBe(200);
    } finally { release.resolve(); }
    expect(await stale).toBe(409);
    expect(runtime.stopCount()).toBe(1);
    expect((await store.getWorkspace(workspace.id))?.status).toBe('RUNNING');
  });

  it('CONDITION 0 — la lecture déclenche un démarrage au lieu de ne rien faire', async () => {
    const runtime = await demarrerFauxRuntime();
    const { app, lireArbre } = await preparer();
    fermetures.push(() => runtime.close(), () => app.close());

    const reponse = await lireArbre();
    await laisserRespirer();

    /* La lecture n'attend pas : elle rend l'état transitoire tout de suite. */
    expect([425, 502]).toContain(reponse.statusCode);

    /* Mais un démarrage est parti — c'est tout le correctif. */
    expect(runtime.demarragesRecus.length).toBeGreaterThan(0);
  });

  it.each([
    ['STARTING', 0, 0],
    ['PENDING', 0, 0],
    ['STARTING', 11 * 60_000, 1],
    ['STOPPED', 0, 1],
    ['FAILED', 0, 1],
    ['STARTING', -60_000, 1],
  ] as const)('uses manager state %s aged %d ms during IDE startup', async (status, age, expectedStarts) => {
    const runtime = await demarrerFauxRuntime();
    const { app, listerRacine, demarrer, projectId, organizationId } = await preparer('STARTING');
    fermetures.push(() => runtime.close(), () => app.close());
    runtime.setWorkspaceObservation(projectId, organizationId, status, new Date(Date.now() - age).toISOString());

    const response = await listerRacine();
    expect([425, 502]).toContain(response.statusCode);
    await expect.poll(() => runtime.observations.length).toBeGreaterThan(0);
    if (expectedStarts) {
      await expect.poll(() => runtime.demarragesRecus.length).toBe(expectedStarts);
    } else {
      const start = await demarrer();
      expect(start.json().status).toBe('starting');
      expect(runtime.demarragesRecus).toHaveLength(0);
    }
  });

  it.each(['headers', 'body'] as const)('bounds a silent observation (%s) before falling back', async (phase) => {
    const runtime = await demarrerFauxRuntime();
    const { app, demarrer } = await preparer('STARTING');
    fermetures.push(() => runtime.close(), () => app.close());
    runtime.silenceObservation(phase);

    const response = await demarrer();
    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe('running');
    expect(runtime.demarragesRecus).toHaveLength(1);
    expect(runtime.fallbackMs()).toBeGreaterThan(0);
    expect(runtime.fallbackMs()).toBeLessThan(5_000);
  });

  it('CONDITION 1 — une rafale de lectures ne déclenche pas une rafale de démarrages', async () => {
    const runtime = await demarrerFauxRuntime();
    const { app, lireArbre } = await preparer();
    fermetures.push(() => runtime.close(), () => app.close());

    await Promise.all(Array.from({ length: 12 }, () => lireArbre()));
    await laisserRespirer();

    /*
     * Douze lectures simultanées, comme à l'ouverture d'un IDE (mesuré : 95
     * requêtes par ouverture, pic à 47 en une seconde). Sans mise en commun,
     * on observerait douze démarrages.
     */
    expect(runtime.demarragesRecus.length).toBe(1);
  });

  it('CONDITION 2 — un démarrage qui échoue est journalisé, jamais avalé', async () => {
    const runtime = await demarrerFauxRuntime();
    runtime.tomberEnPanne();

    const { app, lireArbre } = await preparer();
    fermetures.push(() => runtime.close(), () => app.close());

    const erreurs: unknown[] = [];
    app.log.error = ((...arguments_: unknown[]) => {
      erreurs.push(arguments_[0]);
    }) as typeof app.log.error;

    await lireArbre();
    await laisserRespirer();

    /*
     * Le manager a bien été sollicité et a répondu 500. L'échec doit laisser une
     * trace : c'est BUG-RUNTIME-SILENCE-002 — un `catch` vide remplacerait un
     * blocage silencieux par un autre.
     */
    expect(runtime.demarragesRecus.length).toBeGreaterThan(0);

    const journalisees = JSON.stringify(erreurs);
    expect(journalisees).toContain('workspace.read_triggered_start_failed');
  });

  it('CONDITION 2 bis — après un échec, une nouvelle lecture peut redéclencher', async () => {
    // Garder l'adresse occupée et injoignable pendant les trois lectures.
    const runtime = await demarrerFauxRuntime('agent-injoignable-reserve');
    runtime.tomberEnPanne();

    const { app, lireArbre } = await preparer();
    fermetures.push(
      () => runtime.close(),
      () => app.close(),
    );

    runtime.retenirEchecs();

    const echecs: unknown[] = [];
    app.log.error = ((entry: { event?: string }) => {
      if (entry.event === 'workspace.read_triggered_start_failed') {
        echecs.push(entry);
      }
    }) as typeof app.log.error;

    await lireArbre();
    await expect.poll(() => runtime.demarragesRecus.length, { timeout: 5_000 }).toBe(1);

    // Tant que la réponse du manager est en vol, une lecture doit être dédoublonnée.
    await lireArbre();
    expect(runtime.demarragesRecus.length).toBe(1);
    expect(echecs).toHaveLength(0);

    runtime.libererEchecs();

    /*
     * Le journal est émis dans le catch qui réarme la garde, pas à la réception
     * de la requête par le manager. Une pause fixe ne prouve pas ce réarmement.
     */
    await expect.poll(() => echecs.length, { timeout: 5_000 }).toBe(1);

    await lireArbre();
    await expect.poll(() => runtime.demarragesRecus.length, { timeout: 5_000 }).toBe(2);
    runtime.libererEchecs();
    await expect.poll(() => echecs.length, { timeout: 5_000 }).toBe(2);
  });

  it('CONDITION 0 bis — le déclenchement vaut aussi quand le nom DNS ne résout pas encore', async () => {
    const runtime = await demarrerFauxRuntime('nom-introuvable');
    const { app, lireArbre } = await preparer();
    fermetures.push(() => runtime.close(), () => app.close());

    const reponse = await lireArbre();
    await laisserRespirer();

    /*
     * Le pod et son Service naissent ensemble, mais kube-dns propage avec un
     * délai : pendant cette fenêtre, l'API voit ENOTFOUND et répond `425`. C'est
     * la branche que l'ouverture d'IDE rencontre le plus souvent en production —
     * mesuré le 2026-09-05 sur la prod : 3 réponses `425` en 6 h, toutes portant
     * `getaddrinfo ENOTFOUND workspace-ws-…`, groupées sur UNE seconde.
     */
    /*
     * ⚠️ CETTE ASSERTION ÉTAIT `expect([425, 502]).toContain(...)`, ce qui passe
     * dans LES DEUX MONDES — avec et sans le correctif. Une garde qui ne peut
     * pas rougir ne garde rien (règle 6) : c'est le motif exact que la règle 15
     * désigne comme le défaut dominant de cette campagne.
     *
     * Le `425` est le contrat : `TRANSIENT_CODES` (`app/lib/runtime/retry.ts`)
     * et `packages/runtime-remote/src/index.ts` s'appuient dessus pour
     * continuer d'attendre. Un `502` à la place fait remonter l'erreur à
     * l'utilisateur — les lignes rouges du signalement.
     */
    expect(reponse.statusCode).toBe(425);

    /*
     * Et le CODE, pas seulement le statut : c'est lui que le client consomme.
     * Un 425 portant un autre code laisserait l'erreur remonter quand même.
     */
    expect(reponse.json().code).toBe('WORKSPACE_NOT_STARTED');
    expect(runtime.demarragesRecus.length).toBeGreaterThan(0);
  });

  it('la route `/files?path=.` du signalement rend elle aussi 425, pas 502', async () => {
    /*
     * Le rapport nomme `GET /api/runtime/workspaces/<id>/files?path=.`, et
     * aucun cas ne l'exerçait : toute la couverture portait sur
     * `/files/read?path=tree`. Deux handlers distincts, deux chemins à tenir.
     */
    const runtime = await demarrerFauxRuntime('nom-introuvable');
    const { app, listerRacine } = await preparer();
    fermetures.push(() => runtime.close(), () => app.close());

    const reponse = await listerRacine();
    await laisserRespirer();

    expect(reponse.statusCode).toBe(425);
    expect(reponse.json().code).toBe('WORKSPACE_NOT_STARTED');
    expect(runtime.demarragesRecus.length).toBeGreaterThan(0);
  });
});
