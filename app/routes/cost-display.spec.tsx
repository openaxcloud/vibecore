/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BillingPage from './billing';
import UsagePage from './usage';
import { createI18nInstance } from '~/lib/i18n/runtime';

vi.mock('~/components/dashboard/SaaSLayout', async (original) => ({
  ...(await original<typeof import('~/components/dashboard/SaaSLayout')>()),
  AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

afterEach(cleanup);

const credits = {
  creditsEnabled: true,
  shadow: false,
  balanceCents: 300,
  packBalanceCents: 100,
  totalAvailableCents: 400,
  budgetCapCents: 500,
  periodStart: '2026-08-01T00:00:00Z',
  periodEnd: '2026-09-01T00:00:00Z',
  checkpoints: [],
};

const billing = { plan: { key: 'free', name: 'Free', monthlyCents: 0 }, usage: [], upgradePrompts: [] };

const breakdown = {
  ...credits,
  totalCents: 1931,
  categories: [{ key: 'agent', quantity: 3, unit: 'checkpoints', costCents: 1931 }],
};

describe.each(['fr', 'en'] as const)('cost display %s', (language) => {
  function show(component: typeof BillingPage | typeof UsagePage, data: object) {
    const router = createMemoryRouter([{ path: '/', id: 'page', Component: component }], {
      hydrationData: { loaderData: { page: { language, usage: [], quotas: {}, billing, credits, ...data } } },
    });

    render(
      <I18nextProvider i18n={createI18nInstance(language)}>
        <RouterProvider router={router} />
      </I18nextProvider>,
    );

    return screen.getByRole('main').textContent;
  }

  it('does not present partial measurements as an empty period or an organization total', () => {
    const content = show(UsagePage, { breakdown: { ...breakdown, partial: true, totalCents: null, categories: [] } });
    expect(content).toMatch(/Données partielles|Partial data/);
    expect(content).toContain(language === 'fr' ? 'Aucune donnée de quota' : 'No quota data');
    expect(content).not.toMatch(/Aucune utilisation enregistrée|No usage recorded yet/);
    expect(content).not.toMatch(/€|Aucune dépense mesurée|No metered spend yet/);
  });

  it.each([0, 1931])('withholds a partial total even when the response includes %i cents', (totalCents) => {
    const content = show(UsagePage, { breakdown: { ...breakdown, partial: true, totalCents, categories: [] } });
    expect(content).toContain(language === 'fr' ? 'Total indisponible' : 'Total unavailable');
    expect(content).not.toMatch(/€|Aucune dépense mesurée|No metered spend yet/);
  });

  it('keeps missing spend separate from zero', () => {
    expect(show(BillingPage, {})).toMatch(/Dépenses à l’usage indisponibles|Usage-based spend unavailable/);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('flags the unverified currency of credit balances', () => {
    expect(show(BillingPage, {})).toMatch(/EUR (sans|without) conversion/);
  });

  it('keeps an explicit zero with a known period', () => {
    show(BillingPage, { credits: { ...credits, paygSpentCents: 0 } });
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('0');
  });

  it('hides the API fallback zero when the period is unknown', () => {
    show(BillingPage, { credits: { ...credits, periodStart: null, paygSpentCents: 0 } });
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('never prices an inaccessible plan', () => {
    expect(show(BillingPage, { billingAccessLimited: true, creditsUnavailable: true })).not.toMatch(/€0\.00|0,00\s*€/);
  });

  it('separates an empty response from unavailable amounts', () => {
    expect(
      show(UsagePage, {
        breakdown: {
          ...breakdown,
          totalCents: 0,
          categories: [{ ...breakdown.categories[0], quantity: 0, costCents: 0 }],
        },
      }),
    ).toMatch(/Aucune dépense mesurée|No metered spend yet/);
  });

  it('shows localized metering units with the original quantities and total', () => {
    const fr = language === 'fr';

    const content = show(UsagePage, {
      breakdown: {
        ...breakdown,
        categories: [
          { key: 'compute', quantity: 12.5, unit: fr ? 'unités de calcul' : 'compute units', costCents: 1500 },
          { key: 'deployments', quantity: 2, unit: fr ? 'déploiements' : 'deploys', costCents: 0 },
          { key: 'objectStorage', quantity: 4.25, unit: fr ? 'Gio-mois' : 'GiB-months', costCents: 431 },
        ],
      },
    });

    expect(content).toContain(fr ? '12,5 unités de calcul' : '12.5 compute units');
    expect(content).toContain(fr ? '2 déploiements' : '2 deployments');
    expect(content).toContain(fr ? '4,25 Gio-mois' : '4.25 GiB-months');
    expect(content).toMatch(/19[,.]31/);
  });

  it('labels the current workspace count as active workspaces', () => {
    const content = show(UsagePage, {
      plan: billing.plan,
      quotas: { 'workspaces.active': 5 },
      quotaUsage: { 'workspaces.active': 2 },
    });

    expect(screen.getAllByText(language === 'fr' ? 'Espaces de travail actifs' : 'Active workspaces')).toHaveLength(2);
    expect(content).not.toMatch(/Démarrages|Runtime starts/);
  });

  it('reports incomplete amounts without rendering a zero', () => {
    expect(show(UsagePage, { breakdown: { ...breakdown, totalCents: null } })).not.toContain('€');
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('distinguishes recorded credits from a confirmed payment', () => {
    expect(
      show(BillingPage, {
        credits: { ...credits, ledger: [{ kind: 'CONSUMPTION', deltaCents: -33, createdAt: '2026-08-17T04:00:00Z' }] },
      }),
    ).toMatch(/statut du paiement est indéterminé|Payment status is unknown/);
  });

  it.each([true, false])('explains the scope and charge status (shadow=%s)', (shadow) => {
    const content = show(UsagePage, { breakdown: { ...breakdown, shadow } });

    expect(content).toMatch(/19[,.]31/);
    expect(content).toMatch(/EUR (sans|without) conversion/);
    expect(content).toMatch(/par projet|by project/);
    expect(content).toMatch(shadow ? /non facturée|not charged/ : /indéterminé|unknown/);
  });
});
