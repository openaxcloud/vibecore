/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it } from 'vitest';
import ProgressCompilation from './ProgressCompilation';
import { createI18nInstance } from '~/lib/i18n/runtime';

describe('terminal response progress', () => {
  afterEach(cleanup);
  it.each(['incomplete', 'error'] as const)('does not present a finished %s stage as success', (outcome) => {
    render(
      <I18nextProvider i18n={createI18nInstance('en')}>
        <ProgressCompilation
          streaming={false}
          data={[
            { type: 'progress', label: 'response', status: 'complete', order: 1, message: 'Earlier' },
            { type: 'progress', label: 'response', status: 'complete', outcome, order: 2, message: 'Synthetic' },
          ]}
        />
      </I18nextProvider>,
    );
    expect(screen.getByRole('status').getAttribute('data-progress-state')).toBe('interrupted');
  });
  it.each(['error', 'incomplete'] as const)('preserves %s on replay until the input is replaced', (outcome) => {
    const common = { type: 'progress', label: 'response', status: 'complete' } as const;
    const failure = { ...common, outcome, order: 2, message: 'Synthetic failure' };
    const success = { ...common, outcome: 'complete', order: 1, message: 'Portfolio ready' } as const;
    const i18n = createI18nInstance('en');

    const view = (data: Array<typeof failure | typeof success>) => (
      <I18nextProvider i18n={i18n}>
        <ProgressCompilation streaming={false} data={data} />
      </I18nextProvider>
    );

    const { rerender } = render(view([failure]));
    rerender(view([failure, failure, success]));
    expect(screen.getByRole('status').getAttribute('data-progress-state')).toBe('interrupted');
    rerender(view([success]));
    expect(screen.getByRole('status').getAttribute('data-progress-state')).toBe('done');
  });
});

describe.each(['en', 'fr'] as const)('progress presentation (%s)', (language) => {
  afterEach(cleanup);

  it.each([
    { state: 'working', streaming: true, status: 'in-progress', progress: '0' },
    { state: 'done', status: 'complete', progress: '100' },
    { state: 'done-with-issues', status: 'complete', degraded: true },
    { state: 'interrupted', status: 'complete', failed: true },
    { state: 'not-started', status: 'complete', label: 'quota-exceeded' },
  ] as const)('renders the visible and accessible progress for $state', (example) => {
    render(
      <I18nextProvider i18n={createI18nInstance(language)}>
        <ProgressCompilation
          streaming={'streaming' in example}
          degraded={'degraded' in example}
          failed={'failed' in example}
          data={[
            {
              type: 'progress',
              label: 'label' in example ? example.label : 'response',
              status: example.status,
              order: 1,
              message: 'Synthetic',
            },
          ]}
        />
      </I18nextProvider>,
    );

    const region = screen.getByRole('status');
    expect(region.getAttribute('data-progress-state')).toBe(example.state);

    const bar = region.querySelector('span[style*="width"]');
    const label = region.getAttribute('aria-label');

    if ('progress' in example) {
      const expected = new RegExp(example.progress + '\\s*%');
      expect(region.textContent).toMatch(expected);
      expect(label).toMatch(expected);
      expect(bar?.getAttribute('style')).toContain(example.progress + '%');
    } else {
      expect(region.textContent).not.toContain('%');

      const terminalLabels = {
        interrupted: language === 'fr' ? 'interrompu' : 'interrupted',
        'done-with-issues': language === 'fr' ? 'panneau Problèmes' : 'Problems panel',
        'not-started': language === 'fr' ? 'non démarré' : 'not started',
      };
      expect(label).toContain(terminalLabels[example.state]);
      expect(label).not.toContain('%');
      expect(bar).toBeNull();
    }
  });
});

describe.each(['fr', 'en'])('IDE text status (%s)', (language) => {
  afterEach(cleanup);
  it.each(['working', 'done', 'interrupted'] as const)('reports %s without a percentage or bar', (state) => {
    render(
      <I18nextProvider i18n={createI18nInstance(language)}>
        <ProgressCompilation
          phaseOnly
          streaming={state === 'working'}
          failed={state === 'interrupted'}
          data={[
            {
              type: 'progress',
              label: 'response',
              order: 1,
              message: 'Phase A',
              status: state === 'working' ? 'in-progress' : 'complete',
            },
          ]}
        />
      </I18nextProvider>,
    );

    const region = screen.getByRole('status');
    expect(region.getAttribute('data-progress-state')).toBe(state);
    expect(region.getAttribute('aria-label')).not.toContain('%');
    expect(region.textContent).not.toContain('%');
    expect(region.querySelector('[style*="width"]')).toBeNull();
    expect(region.textContent).toContain(
      state === 'working'
        ? 'Phase A'
        : state === 'done'
          ? language === 'fr'
            ? 'Terminé'
            : 'Done'
          : language === 'fr'
            ? 'Interrompu'
            : 'Interrupted',
    );
  });
});
