import { test as base } from '@playwright/test';

type Phase = 'before-run-key' | 'before-memory-release' | 'after-panel-handoff' | 'failure';
type RecordPhase = (phase: Exclude<Phase, 'failure'>, project: string) => Promise<void>;

export const test = base.extend<{ recordIdeState: RecordPhase }>({
  recordIdeState: async ({ page }, use, info) => {
    const started = Date.now();
    const entries: object[] = [];

    let project: string | undefined;

    async function capture(phase: Phase) {
      try {
        const state = await page.locator('html').evaluate(
          (html, expectedProject) => {
            const visible = (el: Element | null) =>
              Boolean(el?.getClientRects().length && getComputedStyle(el).visibility === 'visible');

            const logs = html.querySelector('.bolt-project-console-tool');
            const run = html.querySelector('[data-testid="button-play-stop"]');

            const known = (value: string | null | undefined, allowed: string[]) =>
              allowed.includes(value ?? '') ? value : null;

            const states = ['idle', 'starting', 'running', 'static', 'stopping', 'error'];
            const panels = ['files', 'editor', 'logs', 'preview', 'agent', 'deployments', 'terminal'];
            const projectSegment = location.pathname.match(/^\/projects\/([^/]+)\/ide\/?$/)?.[1];

            return {
              projectMatchesFixture: expectedProject ? projectSegment === expectedProject : null,
              routePanel: known(new URLSearchParams(location.search).get('panel'), panels),
              selectedPanels: Array.from(html.querySelectorAll('[role="tab"][aria-selected="true"][data-tab-id]'))
                .slice(0, 8)
                .map((el) => known(el.getAttribute('data-panel'), panels)),
              mobilePanel: known(
                html
                  .querySelector('[data-testid="mobile-bottom-navigation"] [aria-current="page"]')
                  ?.getAttribute('data-testid')
                  ?.replace(/^tab-/, ''),
                panels,
              ),
              previewState: known(run?.getAttribute('data-preview-state'), states),
              runState: known(run?.getAttribute('data-run-state'), states),
              splashVisible: visible(html.querySelector('[data-testid="preview-splash-sequence"]')),
              stoppedVisible: visible(html.querySelector('[data-testid="preview-not-running-state"]')),
              logsMounted: Boolean(logs),
              logsVisible: visible(logs),
              systemSelected:
                logs?.querySelectorAll('.bolt-project-console-streams button')[2]?.getAttribute('aria-pressed') ===
                'true',
              logLines: logs?.querySelectorAll('.bolt-project-log-line').length ?? 0,
            };
          },
          project,
          { timeout: 500 },
        );

        entries.push({ phase, elapsedMs: Date.now() - started, ...state });
      } catch {
        entries.push({ phase, unavailable: true });
      }
    }

    await use(async (phase, expectedProject) => {
      project = expectedProject;
      await capture(phase);
    });

    if (info.status !== info.expectedStatus) {
      await capture('failure');
      await info
        .attach('ide-state-at-failure', {
          contentType: 'application/json',
          body: JSON.stringify(entries),
        })
        .catch(() => undefined);
    }
  },
});
