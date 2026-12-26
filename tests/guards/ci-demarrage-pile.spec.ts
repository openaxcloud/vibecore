import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';

/*
 * BUG-CI-008 — la porte E2E meurt AVANT le moindre test.
 *
 * MESURÉ, pas supposé (run E2E 1828, sha `dcfb310f`, 2026-09-09, 49 s) :
 * l'étape « Install Playwright browsers » échoue sur
 *   `Err:10 https://dl.google.com/linux/chrome-stable/deb … Hash Sum mismatch`
 * — l'index amont a été réécrit PENDANT le run (publié 09:41, run 17:16).
 * `--with-deps` déclenche un `apt-get update`, et rien ne le retentait :
 * `Start local dependencies`, `Prepare database`, `Start API` sont restées
 * SKIPPED. Aucun test exécuté, aucun rapport, et la porte de livraison lit
 * « non vert » (déploiement 1581 refusé).
 *
 * Deux choses se défont ici sans qu'aucun test ne rougisse — c'est exactement
 * la « garde manquante » de la règle 15 :
 *   • la boucle de reprise autour de l'installation des navigateurs ;
 *   • la seconde tentative de démarrage de la pile.
 *
 * ⚠️ Les assertions portent sur la CHAÎNE `run:` de l'étape, jamais sur les
 * commentaires qui l'entourent (règle 5) : un test qui lit la prose passe au
 * vert quand on reformule la prose.
 */

const RACINE = join(__dirname, '..', '..');

const RUNTIME = '.github/workflows/e2e-runtime.yml';
const COMPOSE = ['.github/workflows/e2e.yml', '.github/workflows/i18n-live-audit.yml'] as const;
const WORKFLOWS = [...COMPOSE, RUNTIME];

/*
 * Toutes les valeurs `run:` d'un workflow, commentaires retirés — ET CELLES DES
 * ACTIONS LOCALES QU'IL APPELLE.
 *
 * ⚠️ POURQUOI CE SUIVI DES `uses: ./…`. Le 2026-10-01, la préparation de la pile
 * E2E (93 lignes : navigateurs, postgres/redis, base, API, web, admin) a été
 * sortie de `e2e.yml` vers une action composite, pour que le canari iOS puisse
 * la partager sans la dupliquer. Trois cas de ce garde sont alors devenus
 * VERTS-MUETS : ils ne trouvaient plus « aucune étape n'installe les
 * navigateurs » et auraient pu être « corrigés » en les supprimant.
 *
 * Un garde qui cesse de trouver sa cible ne doit pas être recalibré sur la
 * nouvelle adresse : il doit suivre ce que le workflow EXÉCUTE réellement.
 * Sinon la prochaine extraction le rendra muet à son tour.
 */
function etapesRun(chemin: string): string[] {
  const document = parseDocument(readFileSync(join(RACINE, chemin), 'utf8'));
  const runs: string[] = [];
  const actionsLocales = new Set<string>();

  const parcourir = (valeur: unknown) => {
    if (Array.isArray(valeur)) {
      valeur.forEach(parcourir);
      return;
    }

    if (!valeur || typeof valeur !== 'object') {
      return;
    }

    const objet = valeur as Record<string, unknown>;

    if (typeof objet.run === 'string') {
      runs.push(
        objet.run
          .split('\n')
          .filter((ligne) => !ligne.trimStart().startsWith('#'))
          .join('\n'),
      );
    }

    if (typeof objet.uses === 'string' && objet.uses.startsWith('./')) {
      actionsLocales.add(objet.uses.replace(/^\.\//u, ''));
    }

    Object.values(objet).forEach(parcourir);
  };

  parcourir(document.toJS());

  /*
   * Les actions locales appelées sont parcourues à leur tour : c'est ce que le
   * workflow exécute, même si le code n'habite plus dans son fichier.
   */
  for (const action of actionsLocales) {
    const candidats = [join(RACINE, action, 'action.yml'), join(RACINE, action, 'action.yaml')];
    const trouve = candidats.find((c) => existsSync(c));

    expect(
      trouve,
      `le workflow ${chemin} appelle l'action locale « ${action} » qui n'existe pas : ` +
        'la garde ne peut pas lire ce qui est réellement exécuté',
    ).toBeDefined();

    parcourir(parseDocument(readFileSync(trouve!, 'utf8')).toJS());
  }

  return runs;
}

const sharedPath = '.github/scripts/start-local-e2e-dependencies.sh';
const sharedCall = `bash ${sharedPath}`;
const scopedCleanup = 'docker compose -p "$E2E_COMPOSE_PROJECT" --env-file .env -f docker-compose.dev.yml down -v';
const sharedScript = readFileSync(join(RACINE, sharedPath), 'utf8');
type Step = { name?: string; run?: string; uses?: string; if?: string; 'continue-on-error'?: boolean };

function verifyCompose(start: Step | undefined, cleanup: Step | undefined, script: string) {
  expect(start?.run?.trim()).toBe(sharedCall);
  expect(start?.if).toBeUndefined();
  expect(start?.['continue-on-error']).toBeUndefined();
  expect(cleanup?.run?.trim()).toBe(scopedCleanup);
  expect(cleanup?.if).toBe("always() && env.E2E_COMPOSE_PROJECT != ''");

  const lines = script
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));

  const up = 'compose up -d --wait --wait-timeout 180 postgres redis mailpit';
  const first = lines.indexOf(`if ! ${up}; then`);
  const retry = lines.indexOf(up);
  expect(first).toBeGreaterThan(-1);
  expect(lines.slice(first + 1, retry)).toContain('compose down -v || true');
  expect(lines[retry + 1]).toBe('fi');
  expect(lines.filter((line) => line.includes('compose up -d'))).toHaveLength(2);
  expect(lines.filter((line) => line.includes('docker compose'))).toEqual([
    'docker compose -p "$project" --env-file .env -f docker-compose.dev.yml "$@"',
  ]);
  expect(lines).toContain('project="e2e-$(cat /proc/sys/kernel/random/uuid)"');
  expect(lines).toContain('echo "E2E_COMPOSE_PROJECT=$project" >> "$GITHUB_ENV"');
  expect(lines).toContain('set -euo pipefail');
  expect(lines).toContain('binding=$(compose port "$1" "$2") || return 1');
  expect(lines).toContain(
    String.raw`[[ $binding =~ ^127\.0\.0\.1:([1-9][0-9]{0,4})$ ]] && (( BASH_REMATCH[1] <= 65535 )) || return 1`,
  );
  expect(lines).toContain('for published in "$pg" "$redis" "$smtp" "$ui"; do');
  expect(lines).toContain('until (exec 3<>"/dev/tcp/127.0.0.1/$published") 2>/dev/null; do');
  expect(lines).toContain('if (( SECONDS >= deadline )); then');
  expect(lines).toContain('exit 1');

  for (const [variable, service, target, exported] of [
    ['pg', 'postgres', '5432', 'POSTGRES_PORT'],
    ['redis', 'redis', '6379', 'REDIS_PORT'],
    ['smtp', 'mailpit', '1025', 'SMTP_PORT'],
    ['ui', 'mailpit', '8025', 'MAILPIT_UI_PORT'],
  ]) {
    expect(lines).toContain(`${variable}=$(port ${service} ${target})`);
    expect(lines).toContain(`echo "${exported}=$${variable}"`);
  }
  expect(lines).toContain('echo "DATABASE_URL=postgresql://vibecore:vibecore@127.0.0.1:$pg/vibecore"');
  expect(lines).toContain('echo "REDIS_URL=redis://127.0.0.1:$redis"');
  expect(lines.at(-1)).toBe('} >> "$GITHUB_ENV"');
}

describe('BUG-CI-008 — la pile E2E se remet d’un amont qui hoquette', () => {
  it.each(WORKFLOWS)('%s expose bien des étapes `run` (règle 14 : la lecture a lu quelque chose)', (chemin) => {
    /* Un « 0 résultat » n'informe que si la recherche a tourné sur la bonne cible. */
    expect(etapesRun(chemin).length).toBeGreaterThan(3);
  });

  it.each(WORKFLOWS)('%s retente l’installation des navigateurs, de façon bornée', (chemin) => {
    const etape = etapesRun(chemin).find((run) => run.includes('playwright install'));

    expect(etape, 'aucune étape n’installe les navigateurs').toBeDefined();

    /* Une boucle de reprise… */
    expect(etape).toMatch(/for attempt in/);

    /* …BORNÉE, et qui échoue franchement à la dernière (jamais un `|| true` final). */
    expect(etape).toMatch(/exit 1/);

    /*
     * La purge de l'index apt est ce qui RÉPARE un Hash Sum mismatch : sans
     * elle, la reprise réutilise l'index périmé et échoue à l'identique — une
     * reprise qui ne peut pas réussir n'est qu'un rouge trois fois plus lent.
     */
    expect(etape).toContain('/var/lib/apt/lists/');
  });

  it.each(WORKFLOWS)('%s laisse la sortie d’erreur visible sur la commande dont on lit le résultat', (chemin) => {
    const etape = etapesRun(chemin).find((run) => run.includes('playwright install'))!;

    /* Règle 13 : masquer stderr transforme un échec en résultat vide. */
    expect(etape).not.toMatch(/playwright install[^\n]*2>\/dev\/null/);
  });

  it('exige des sondes de disponibilité PostgreSQL, Redis et Mailpit dans Compose', () => {
    const services = parseDocument(readFileSync(join(RACINE, 'docker-compose.dev.yml'), 'utf8')).toJS().services;
    expect(services.postgres.healthcheck.test).toEqual(['CMD-SHELL', 'pg_isready -U vibecore -d vibecore']);
    expect(services.redis.healthcheck.test).toEqual(['CMD', 'redis-cli', 'ping']);
    expect(services.mailpit.healthcheck.test).toEqual([
      'CMD',
      'wget',
      '-q',
      '--spider',
      'http://127.0.0.1:8025/api/v1/info',
    ]);
  });

  it.each(COMPOSE)('%s attend la SANTÉ de la pile et lui laisse une seconde tentative', (chemin) => {
    const jobs = parseDocument(readFileSync(join(RACINE, chemin), 'utf8')).toJS().jobs;

    for (const job of chemin === COMPOSE[0] ? ['e2e', 'canari-ios'] : ['live-audit']) {
      const steps: Step[] = jobs[job].steps;

      let setupSteps = steps;

      if (chemin === COMPOSE[0]) {
        const uses = './.github/actions/preparer-pile-e2e';
        expect(steps.filter((step) => step.uses === uses)).toHaveLength(1);
        setupSteps = parseDocument(readFileSync(join(RACINE, uses, 'action.yml'), 'utf8')).toJS().runs.steps;
      }

      verifyCompose(
        setupSteps.find((s) => s.name === 'Start local dependencies'),
        steps.find((s) => s.name === 'Remove local dependencies'),
        sharedScript,
      );
    }
  });
});

describe('negative controls for the shared Compose setup', () => {
  const start = { run: sharedCall };
  const cleanup = { run: scopedCleanup, if: "always() && env.E2E_COMPOSE_PROJECT != ''" };
  it('rejects a missing script invocation', () =>
    expect(() => verifyCompose(undefined, cleanup, sharedScript)).toThrow());
  it('rejects loss of the healthy retry', () =>
    expect(() =>
      verifyCompose(start, cleanup, sharedScript.replace('  compose up -d --wait ', '  compose up -d ')),
    ).toThrow());
  it('rejects missing environment propagation', () =>
    expect(() => verifyCompose(start, cleanup, sharedScript.replace('REDIS_URL=', 'UNUSED_URL='))).toThrow());
  it('rejects unscoped teardown', () =>
    expect(() => verifyCompose(start, { ...cleanup, run: 'docker compose down -v' }, sharedScript)).toThrow());
  it('rejects a missing port lookup', () =>
    expect(() =>
      verifyCompose(start, cleanup, sharedScript.replace('pg=$(port postgres 5432)', 'pg=55432')),
    ).toThrow());
});

describe('le banc Kubernetes privé', () => {
  it('exige la recette Chromium et nettoie même après son échec', () => {
    const job = parseDocument(readFileSync(join(RACINE, RUNTIME), 'utf8')).toJS().jobs['e2e-runtime'];
    const steps: { run?: string; if?: string; 'timeout-minutes'?: number; 'continue-on-error'?: boolean }[] = job.steps;

    const index = steps.findIndex(
      (step) => step.run === 'pnpm exec tsx scripts/private-runtime-recipe/run.ts --browser',
    );

    expect(index).toBeGreaterThanOrEqual(0);
    expect(steps[index].if).toBeUndefined();
    expect(steps[index]['timeout-minutes']).toBeGreaterThan(0);
    expect(steps[index]['continue-on-error'] ?? false).toBe(false);
    expect(job['continue-on-error'] ?? false).toBe(false);
    expect(steps.slice(index + 1)).toContainEqual(
      expect.objectContaining({
        if: 'always()',
        run: expect.stringContaining('scripts/private-runtime-recipe/run.ts --browser --cleanup'),
      }),
    );
  });

  it('attend les rollouts et la migration puis valide le runtime avant Chromium', () => {
    const recipe = readFileSync(join(RACINE, 'scripts/private-runtime-recipe/run.ts'), 'utf8');
    const rollout = "'rollout', 'status', `deployment/${service}`, '--timeout=180s'";

    const gates = [
      "for (const service of ['postgres', 'redis'])",
      rollout,
      "'--for=condition=complete', 'job/migrate', '--timeout=600s'",
      "for (const service of ['api', 'manager'])",
      rollout,
      "'rollout', 'status', 'deployment/preview-proxy', '--timeout=180s'",
      "await run('node_modules/.bin/tsx', ['scripts/qa/runtime-e2e-preflight.ts']);",
      "await run('node_modules/.bin/tsx', ['scripts/validate-runtime-api-kubernetes.ts']",
      "await run('bash', ['scripts/qa/runtime-e2e-browser.sh']",
      'throw error;',
      'finally {',
      'await cleanup();',
    ];

    let previous = -1;

    for (const gate of gates) {
      previous = recipe.indexOf(gate, previous + 1);
      expect(previous, gate).toBeGreaterThanOrEqual(0);
    }
  });
});

/*
 * L'AUTRE MOITIÉ (règle 6). L'assertion `--wait` ci-dessus ne garantit quelque
 * chose que si les services déclarent un healthcheck : sans lui, `--wait`
 * n'attend que « running » et l'assertion passerait à vide. Les deux moitiés
 * doivent donc rougir ensemble, et vivre dans le même fichier.
 */
describe('BUG-CI-008 — ce sur quoi `--wait` s’appuie existe (règle 10)', () => {
  const compose = parseDocument(readFileSync(join(RACINE, 'docker-compose.dev.yml'), 'utf8')).toJS() as {
    services?: Record<string, { healthcheck?: { test?: unknown } }>;
  };

  it.each(['postgres', 'redis', 'mailpit'])('le service %s déclare un healthcheck', (service) => {
    expect(compose.services?.[service], `service ${service} absent`).toBeDefined();
    expect(compose.services?.[service]?.healthcheck?.test, `healthcheck ${service} absent`).toBeTruthy();
  });
});
