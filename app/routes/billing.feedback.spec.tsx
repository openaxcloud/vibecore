/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Request as FetchRequest } from 'node-fetch';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BillingPage from './billing';
import { createI18nInstance } from '~/lib/i18n/runtime';

vi.mock('~/components/dashboard/SaaSLayout', () => ({
  AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  ActivityList: () => null,
  StatGrid: () => null,
  LinkButton: () => null,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const fixture = {
  language: 'fr',
  billing: { plan: { key: 'free', name: 'Free', monthlyCents: 0 }, usage: [], upgradePrompts: [] },
  credits: {
    creditsEnabled: true,
    shadow: false,
    balanceCents: 0,
    packBalanceCents: 0,
    totalAvailableCents: 0,
    budgetCapCents: null,
    serviceShutdownCents: null,
    checkpoints: [],
  },
  creditsUnavailable: false,
  billingAccessLimited: false,
};

describe('billing action feedback accessibility', () => {
  it.each([true, false])('announces a submitted limit result (success=%s)', async (success) => {
    // node-fetch accepts jsdom's AbortSignal when the data router creates requests.
    vi.stubGlobal('Request', FetchRequest);

    let actionSucceeds = success;

    const action = vi.fn(async ({ request }: { request: Request }) => {
      const form = await request.formData();
      expect(form.get('intent')).toBe('set-limits');

      return actionSucceeds
        ? { successKey: 'billing.feedback.limitUpdated' }
        : { errorKey: 'billing.feedback.zeroSpendLimit' };
    });
    const router = createMemoryRouter(
      [{ path: '/billing', loader: () => fixture, action, Component: BillingPage, HydrateFallback: () => null }],
      {
        initialEntries: ['/billing'],
      },
    );

    const i18n = createI18nInstance('fr');
    render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>,
    );

    const save = await screen.findByRole('button', { name: i18n.t('billing.spend.save') });
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    expect(status.childElementCount).toBe(0);
    fireEvent.click(save);

    const feedback = await screen.findByRole(success ? 'status' : 'alert');
    await waitFor(() =>
      expect(feedback.textContent).toBe(
        i18n.t(success ? 'billing.feedback.limitUpdated' : 'billing.feedback.zeroSpendLimit'),
      ),
    );
    expect(screen.getByRole('status')).toBe(status);
    expect(action).toHaveBeenCalledOnce();

    if (success) {
      expect(feedback.getAttribute('aria-live')).toBe('polite');
      expect(screen.queryByRole('alert')).toBeNull();

      actionSucceeds = false;
      fireEvent.click(save);

      const error = await screen.findByRole('alert');
      await waitFor(() => expect(document.activeElement).toBe(error));
      expect(screen.getByRole('status')).toBe(status);
      expect(status.textContent).toBe('');
      expect(status.childElementCount).toBe(0);
    } else {
      await waitFor(() => expect(document.activeElement).toBe(feedback));
      expect(status.textContent).toBe('');
      expect(status.childElementCount).toBe(0);

      // Resubmitting the same invalid value reuses the alert. A new result must focus it again.
      save.focus();
      expect(document.activeElement).toBe(save);
      fireEvent.click(save);
      await waitFor(() => expect(document.activeElement).toBe(feedback));
      expect(action).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('alert')).toBe(feedback);
    }

    router.dispose();
  });
});

describe('billing plan commands', () => {
  it.each([
    ['ACTIVE', false],
    ['TRIALING', false],
    ['PAST_DUE', false],
    ['CANCELED', true],
  ] as const)('offers checkout only when eligible (%s)', async (status, canCheckout) => {
    vi.stubGlobal('Request', FetchRequest);

    const data = {
      ...fixture,
      billing: {
        ...fixture.billing,
        subscription: { status },
        upgradePrompts: [{ planKey: 'team', name: 'Team' }],
      },
    };
    const router = createMemoryRouter(
      [{ path: '/billing', loader: () => data, Component: BillingPage, HydrateFallback: () => null }],
      { initialEntries: ['/billing'] },
    );

    const i18n = createI18nInstance('fr');

    try {
      render(
        <I18nextProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nextProvider>,
      );

      const portal = await screen.findByRole('button', { name: i18n.t('billing.actions.openPortal') });
      expect(portal.closest('form')?.querySelector('input[name=intent]')?.getAttribute('value')).toBe('portal');
      expect(Boolean(document.querySelector('form input[name=planKey][value=team]'))).toBe(canCheckout);
    } finally {
      router.dispose();
    }
  });
});

describe.each(['fr', 'en'] as const)('credit balances in %s', (language) => {
  it.each([true, false, undefined])(
    'separates the E-Code wallet, provider and plan when creditsEnabled=%s',
    async (creditsEnabled) => {
      vi.stubGlobal('Request', FetchRequest);

      const router = createMemoryRouter(
        [
          {
            path: '/billing',
            Component: BillingPage,
            HydrateFallback: () => null,
            loader: () => ({
              ...fixture,
              language,
              billing: { ...fixture.billing, plan: { ...fixture.billing.plan, monthlyCents: 1900 } },
              credits: {
                ...fixture.credits,
                shadow: true,
                creditsEnabled,
                blockExternalAi: creditsEnabled === undefined ? undefined : false,
                budgetCapCents: creditsEnabled ? 50000 : null,
                paygSpentCents: 2962,
              },
            }),
          },
        ],
        { initialEntries: ['/billing'] },
      );
      render(
        <I18nextProvider i18n={createI18nInstance(language)}>
          <RouterProvider router={router} />
        </I18nextProvider>,
      );

      const fr = language === 'fr';
      await screen.findByText(fr ? 'Crédits E-Code (USD)' : 'E-Code credits (USD)');

      const text = document.body.textContent!.replace(/\s/g, ' ');
      expect(text).toContain(
        fr
          ? 'Le solde de votre fournisseur IA est distinct, même avec votre propre clé (BYOK).'
          : 'Your AI provider manages its own balance separately, including when you use your own key (BYOK).',
      );
      expect(text).toContain(fr ? '19,00 €' : '€19.00');
      expect(text).toContain(fr ? '0,00 $US' : 'US$0.00');
      expect(text.includes(fr ? 'Mode simulation' : 'Preview mode')).toBe(creditsEnabled === false);
      expect(Boolean(screen.queryByRole('progressbar'))).toBe(creditsEnabled === true);
      expect(text.includes(fr ? '29,62 $US' : 'US$29.62')).toBe(creditsEnabled === true);

      if (creditsEnabled === undefined) {
        expect(text).toContain(fr ? 'État de facturation inconnu' : 'Billing status unknown');
      }

      router.dispose();
    },
  );
});

it.each(['fr', 'en'] as const)(
  'never renders fallback zero balances or plan prices as known in %s',
  async (language) => {
    vi.stubGlobal('Request', FetchRequest);

    const router = createMemoryRouter(
      [
        {
          path: '/billing',
          Component: BillingPage,
          HydrateFallback: () => null,
          loader: () => ({
            ...fixture,
            language,
            creditsUnavailable: true,
            billingAccessLimited: true,
            billing: { ...fixture.billing, plan: { key: 'unavailable', name: 'Unavailable', monthlyCents: 0 } },
          }),
        },
      ],
      { initialEntries: ['/billing'] },
    );
    render(
      <I18nextProvider i18n={createI18nInstance(language)}>
        <RouterProvider router={router} />
      </I18nextProvider>,
    );
    await screen.findByText(
      language === 'fr' ? 'Impossible de charger les crédits et l’utilisation' : 'Credits and usage could not load',
    );

    const text = document.body.textContent!.replace(/\s/g, ' ');
    expect(text).toContain(language === 'fr' ? 'Statut indisponible' : 'Status unavailable');
    expect(text).not.toMatch(/0,00 (?:€|\$US)|(?:€|US\$)0\.00/);
    expect(screen.queryByRole('progressbar')).toBeNull();
    router.dispose();
  },
);
