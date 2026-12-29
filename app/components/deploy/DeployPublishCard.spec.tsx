/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeployPublishCard, deploymentDrafts } from './DeployPublishCard';

const fetchers = vi.hoisted(() => ({
  call: 0,
  detect: {
    state: 'idle',
    data: { detected: { mode: 'server', framework: 'express', reason: '', pending: false } },
    load: vi.fn(),
  },
  rate: {
    state: 'idle',
    data: {
      rateCard: {
        version: 1,
        currency: 'USD',
        compute: { unitCents: 0.01, requestCents: 0 },
        planKey: 'test',
        defaultMachineSize: 'small',
        machineSizes: [
          { key: 'small', label: 'Small', vcpu: 1, ramGb: 1, computeUnitsPerSecond: 1, available: true },
          { key: 'large', label: 'Large', vcpu: 2, ramGb: 2, computeUnitsPerSecond: 2, available: true },
          {
            key: 'blocked',
            label: 'Blocked',
            vcpu: 4,
            ramGb: 4,
            computeUnitsPerSecond: 4,
            available: false,
            reason: 'plan',
          },
        ],
      },
    },
    load: vi.fn(),
  },
}));
vi.mock('react-router', () => ({
  useFetcher: () => (fetchers.call++ % 2 === 0 ? fetchers.detect : fetchers.rate),
  useRevalidator: () => ({ state: 'idle' }),
}));

const locale = vi.hoisted(() => ({ language: 'en' }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: locale, t: (key: string) => key }) }));
beforeEach(() => {
  locale.language = 'en';
  deploymentDrafts.clear();
  fetchers.call = 0;
  fetchers.detect.data.detected.mode = 'server';
  fetchers.detect.state = 'idle';
  fetchers.detect.data.detected.pending = false;
  vi.clearAllMocks();
});
afterEach(cleanup);

const props = { projectId: 'isolated-project', workspaceId: 'isolated-workspace', busy: false, building: false };
describe('managed publication form in the canonical panel', () => {
  it.each([
    ['fr', 'Aperçu', 'Préproduction', 'Production', 'Publier en ', 'Destination sélectionnée : '],
    ['en', 'Preview', 'Staging', 'Production', 'Publish to ', 'Selected destination: '],
  ])(
    'names the selected destination before submission (%s)',
    (language, preview, staging, production, action, hint) => {
      locale.language = language;

      const onSubmit = vi.fn();
      const card = <DeployPublishCard {...props} onSubmit={onSubmit} />;
      const view = render(card);
      const environment = screen.getByRole('combobox', { name: language === 'fr' ? 'Environnement' : 'Environment' });

      const check = (destination: string) => {
        const description =
          hint +
          destination +
          (language === 'fr'
            ? '. Une fois l’application en ligne, vous pouvez partager son lien. Qui peut l’ouvrir dépend des réglages d’accès.'
            : '. Once the app is online, you can share its link. Who can open it depends on the access settings.');
        const button = screen.getByRole('button', {
          name: action + (language === 'fr' ? destination.toLowerCase() : destination),
          description,
        });

        expect(button.getAttribute('aria-describedby')).toBe(screen.getByText(description).id);
      };

      check(preview);
      fireEvent.change(environment, { target: { value: 'staging' } });
      check(staging);
      fireEvent.change(environment, { target: { value: 'production' } });
      check(production);
      view.unmount();
      render(card);
      check(production);
      expect(onSubmit).not.toHaveBeenCalled();
    },
  );

  it('restores a memory-only draft after shell remount and isolates another workspace', () => {
    const onSubmit = vi.fn();
    const first = render(<DeployPublishCard {...props} onSubmit={onSubmit} />);
    fireEvent.change(first.container.querySelector('textarea[name="envVars"]')!, {
      target: { value: 'DEMO=isolated' },
    });
    fireEvent.change(first.container.querySelector('select[name="machineSize"]')!, { target: { value: 'large' } });
    fireEvent.click(first.container.querySelector('input[type="radio"][value="static"]')!);
    first.unmount();

    const restored = render(<DeployPublishCard {...props} onSubmit={onSubmit} />);
    expect((restored.container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('DEMO=isolated');
    expect((restored.container.querySelector('input[type="radio"][value="static"]') as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(restored.container.querySelector('input[type="radio"][value="server"]')!);
    expect((restored.container.querySelector('select[name="machineSize"]') as HTMLSelectElement).value).toBe('large');
    restored.unmount();

    const other = render(<DeployPublishCard {...props} workspaceId="other" onSubmit={onSubmit} />);
    expect((other.container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
  });
  it('allows retry after a callback returns without changing busy', async () => {
    const onSubmit = vi.fn();
    const { container } = render(<DeployPublishCard {...props} onSubmit={onSubmit} />);
    await act(async () => {
      fireEvent.submit(container.querySelector('form')!);
    });
    await act(async () => {
      fireEvent.submit(container.querySelector('form')!);
    });
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });
  it('keeps the form locked until the actual request settles', async () => {
    let resolve!: () => void;

    const onSubmit = vi.fn(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );

    const { container } = render(<DeployPublishCard {...props} onSubmit={onSubmit} />);
    fireEvent.submit(container.querySelector('form')!);
    fireEvent.submit(container.querySelector('form')!);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolve();
    });
    fireEvent.submit(container.querySelector('form')!);
    expect(onSubmit).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolve();
    });
  });

  it('preserves detected server mode, selected machine and workspace in a single submission', () => {
    const onSubmit = vi.fn();
    const { container } = render(<DeployPublishCard {...props} onSubmit={onSubmit} />);
    const size = container.querySelector('select[name="machineSize"]')!;
    fireEvent.change(size, { target: { value: 'large' } });
    expect((container.querySelector('option[value="blocked"]') as HTMLOptionElement).disabled).toBe(true);

    const form = container.querySelector('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    const body = onSubmit.mock.calls[0][0] as FormData;
    expect(Object.fromEntries(body)).toMatchObject({
      provider: 'server',
      machineSize: 'large',
      workspaceId: 'isolated-workspace',
      environment: 'preview',
    });
    expect(fetchers.detect.load).toHaveBeenCalledWith(
      '/projects/isolated-project/deployments?detect=1&workspace=isolated-workspace',
    );
    expect(fetchers.rate.load).toHaveBeenCalledWith('/projects/isolated-project/deployments?rateCard=1');
  });
  it('requires successful detection or a deliberate advanced override', () => {
    fetchers.detect.data.detected.mode = 'unknown';

    const onSubmit = vi.fn();
    const { container } = render(<DeployPublishCard {...props} onSubmit={onSubmit} />);
    fireEvent.submit(container.querySelector('form')!);
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(container.querySelector('input[type="radio"][value="static"]')!);
    fireEvent.submit(container.querySelector('form')!);
    expect((onSubmit.mock.calls[0][0] as FormData).get('provider')).toBe('static');
    expect((onSubmit.mock.calls[0][0] as FormData).has('machineSize')).toBe(false);
  });
  it('blocks another publication while a build or request is pending', () => {
    const onSubmit = vi.fn();
    const { container } = render(<DeployPublishCard {...props} building onSubmit={onSubmit} />);
    fireEvent.submit(container.querySelector('form')!);
    expect(onSubmit).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: /publishing/i }) as HTMLButtonElement).disabled).toBe(true);
  });
});

it.each([
  ['fr', 'Publier en aperçu', 'Impossible de déterminer comment déployer cette application.', 'Relancer la détection'],
  ['en', 'Publish to Preview', 'Could not detect how this app should deploy.', 'Re-detect'],
])(
  'keeps the unavailable publish action discoverable after inconclusive detection (%s)',
  (lang, name, reason, retry) => {
    locale.language = lang;
    fetchers.detect.data.detected.mode = 'unknown';

    const onSubmit = vi.fn();
    render(<DeployPublishCard {...props} onSubmit={onSubmit} />);

    const button = screen.getByRole('button', { name });
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute('type')).toBe('button');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(
      screen.getByRole('button', { name, description: (text) => text.includes(reason) && text.includes(retry) }),
    ).toBe(button);
    fireEvent.click(button);
    expect(onSubmit).not.toHaveBeenCalled();
  },
);

it('shows failure only after a settled inconclusive result and submits once when ready', async () => {
  const result = fetchers.detect.data.detected;
  result.mode = 'unknown';
  fetchers.detect.state = 'loading';

  const onSubmit = vi.fn();
  const card = <DeployPublishCard {...props} onSubmit={onSubmit} />;
  const view = render(card);
  const reason = 'Could not detect how this app should deploy.';

  expect(screen.queryByText(reason)).toBeNull();
  fetchers.detect.state = 'idle';
  result.pending = true;
  view.rerender(<DeployPublishCard {...props} onSubmit={onSubmit} />);
  expect(screen.queryByText(reason)).toBeNull();
  expect(screen.getByRole('button', { name: 'Re-detect' })).toBeTruthy();
  result.pending = false;
  view.rerender(<DeployPublishCard {...props} onSubmit={onSubmit} />);
  expect(screen.getByText(reason)).toBeTruthy();
  fireEvent.submit(view.container.querySelector('form')!);
  expect(onSubmit).not.toHaveBeenCalled();
  result.mode = 'static';
  view.rerender(<DeployPublishCard {...props} onSubmit={onSubmit} />);
  expect(screen.queryByText(reason)).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Publish to Preview' }));
  });
  expect(onSubmit).toHaveBeenCalledTimes(1);
});
