/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Request as FetchRequest } from 'node-fetch';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import UsagePage from './usage';
import { createI18nInstance } from '~/lib/i18n/runtime';

vi.mock('~/components/dashboard/SaaSLayout', () => ({
  AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  StatGrid: ({ stats }: { stats: Array<{ label: string; value: string; detail: string }> }) => (
    <>
      {stats.map((item) => (
        <div key={item.label}>
          {item.label} {item.value} {item.detail}
        </div>
      ))}
    </>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('usage member limit failure recovery', () => {
  it.each(['fr', 'en'] as const)('announces repeated failures and preserves the draft in %s', async (language) => {
    vi.stubGlobal('Request', FetchRequest);

    let offscreen = true;

    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') === 'alert') {
        return {
          ...originalRect.call(this),
          top: offscreen ? -100 : 100,
          bottom: offscreen ? -50 : 150,
        } as DOMRect;
      }

      return originalRect.call(this);
    });

    const action = vi.fn(async ({ request }: { request: Request }) => {
      const form = await request.formData();
      expect(form.get('limitDollars')).toBe('123');
      expect(form.get('userId')).toBe('synthetic-member');

      return { errorKey: 'usage.feedback.limitFailed' };
    });
    const router = createMemoryRouter(
      [
        {
          path: '/usage',
          Component: UsagePage,
          HydrateFallback: () => null,
          action,
          loader: () => ({
            language,
            usage: [],
            quotas: {},
            plan: { name: 'Pro' },
            breakdown: null,
            memberLimits: { limits: [], members: [{ userId: 'synthetic-member', name: 'Synthetic member' }] },
          }),
        },
      ],
      { initialEntries: ['/usage'] },
    );

    const i18n = createI18nInstance(language);
    render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>,
    );

    const input = await screen.findByRole('spinbutton');
    fireEvent.change(input, { target: { value: '123' } });

    const save = screen.getByRole('button', { name: i18n.t('billing.common.save') });

    for (const attempt of [1, 2]) {
      input.focus();
      fireEvent.click(save);

      const alert = await screen.findByRole('alert');
      await waitFor(() => expect(action).toHaveBeenCalledTimes(attempt));
      await waitFor(() => expect(document.activeElement).toBe(alert));
      expect(alert.textContent).toBe(i18n.t('usage.feedback.limitFailed'));
      expect((input as HTMLInputElement).value).toBe('123');
    }
    offscreen = false;
    input.focus();
    fireEvent.click(save);
    await waitFor(() => expect(action).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(router.state.navigation.state).toBe('idle'));
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole('alert').textContent).toBe(i18n.t('usage.feedback.limitFailed'));
  });
});

describe.each(['fr', 'en'] as const)('resource estimates in %s', (language) => {
  it.each([false, true, undefined])(
    'keeps the projection separate from invoice status when creditsEnabled=%s',
    async (creditsEnabled) => {
      vi.stubGlobal('Request', FetchRequest);

      const fr = language === 'fr';

      const router = createMemoryRouter(
        [
          {
            path: '/usage',
            Component: UsagePage,
            HydrateFallback: () => null,
            loader: () => ({
              language,
              usage: [{ id: 'event', type: 'ai.outputTokens', quantity: 99999 }],
              quotas: { 'ai.inputTokens': 5000000, 'ai.outputTokens': 100000 },
              quotaUsage:
                creditsEnabled === undefined
                  ? { 'ai.inputTokens': 4200001 }
                  : { 'ai.inputTokens': 4200001, 'ai.outputTokens': 70000 },
              plan: { name: 'Pro' },
              memberLimits: null,
              breakdown: {
                shadow: true,
                creditsEnabled,
                totalCents: 2962,
                categories: [{ key: 'agent', label: 'Agent', unit: 'checkpoints', quantity: 7, costCents: 2962 }],
                checkpointInputTokens: 88888,
                checkpointOutputTokens: 88888,
              },
            }),
          },
        ],
        { initialEntries: ['/usage'] },
      );
      render(
        <I18nextProvider i18n={createI18nInstance(language)}>
          <RouterProvider router={router} />
        </I18nextProvider>,
      );
      await screen.findByText(fr ? 'Estimation par ressource (USD)' : 'Estimated usage by resource (USD)');

      const text = document.body.textContent!.replace(/\s/g, ' ');
      expect(text).toContain(fr ? '29,62 $US' : 'US$29.62');
      expect(text).not.toContain('€');
      expect(text).not.toMatch(/88[ ,]?888|99[ ,]?999/);

      const projection = fr
        ? 'Projection non facturée · débits E-Code désactivés'
        : 'Unbilled projection · E-Code debits disabled';
      expect(text.includes(projection)).toBe(creditsEnabled === false);

      if (creditsEnabled === undefined) {
        expect(text).toContain(fr ? 'État de facturation inconnu' : 'Billing status unknown');
        expect(text).toContain(fr ? 'Jetons IA Indisponible' : 'AI tokens Unavailable');
        expect(text).not.toContain(fr ? 'en sortie' : 'output tokens.');
        expect(screen.getAllByRole('progressbar')).toHaveLength(1);
      } else {
        expect(text).toContain(
          fr
            ? 'Quota mensuel · 4 200 001 jetons en entrée et 70 000 en sortie'
            : 'Monthly quota · 4,200,001 input tokens and 70,000 output tokens',
        );

        if (creditsEnabled) {
          expect(text).toContain(
            fr
              ? 'Estimation · consultez votre facture pour les débits'
              : 'Estimate only · check your invoice for charges',
          );
        }
      }

      router.dispose();
    },
  );
});
