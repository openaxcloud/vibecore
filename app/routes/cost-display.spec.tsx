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
    expect(content).not.toMatch(/€|Aucune dépense mesurée|No metered spend yet/);
  });

  it('filters the counter and history together and localizes storage and activity', () => {
    const usage = [
      {
        id: '1',
        type: 'storage.objectGiBMonths',
        quantity: 1,
        metadata: { gibMonths: 1 / 30 },
        createdAt: '2026-03-01T00:00:00Z',
      },
      { id: '2', type: 'database.activeHours', quantity: 7, createdAt: '2026-03-20T12:00:00Z' },
      { id: '3', type: 'database.storageGiBMonths', quantity: 4, createdAt: '2026-02-28T22:00:00Z' },
    ];
    const content = show(BillingPage, {
      billing: { ...billing, usage },
      credits: { ...credits, periodStart: '2026-03-01T00:00:00Z', periodEnd: '2026-04-01T00:00:00Z' },
    });
    expect(content).toMatch(/Stockage d’objets \(Gio-mois\)|Object storage \(GiB-months\)/);
    expect(content).toMatch(/base de données \(heures\)|Database activity \(hours\)/);
    expect(content).toMatch(/0[,.]033333/);
    expect(content).toMatch(/7 \(arrondi au supérieur\)|7 \(rounded up\)/);
    expect(content).not.toMatch(/28 (févr|Feb)|gi bmonths|Activité enregistrée/);
    expect(screen.getAllByText('2').length).toBeGreaterThan(0);
  });

  it('keeps the history notice when a capped list has no visible rows', () => {
    const content = show(BillingPage, { billing: { ...billing, usagePartial: true } });
    expect(content).toMatch(/Historique partiel|Partial history/);
    expect(content).not.toMatch(/Aucun événement d’utilisation|No usage events yet/);
  });

  it('keeps missing spend separate from zero', () => {
    expect(show(BillingPage, {})).toMatch(/Dépenses à l’usage indisponibles|Usage-based spend unavailable/);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('flags the unverified currency of credit balances', () => {
    const content = show(BillingPage, {});
    expect(content).toMatch(/devise indéterminée|currency unknown/);
    expect(content).not.toMatch(/€4\.00|4,00\s*€/);
  });

  it('localizes the reported wallet currency without applying it to the plan', () => {
    const content = show(BillingPage, { credits: { ...credits, currency: 'usd', paygSpentCents: 125 } });
    expect(content).toMatch(language === 'fr' ? /4,00\s*USD/ : /USD\s*4\.00/);
    expect(content).toMatch(language === 'fr' ? /1,25\s*USD/ : /USD\s*1\.25/);
    expect(content).toMatch(/devise indéterminée|currency unknown/);
  });

  it('keeps category currencies distinct from an unknown total', () => {
    const content = show(UsagePage, {
      breakdown: {
        ...breakdown,
        currency: null,
        categories: [
          { key: 'database', quantity: 40 / 30, unit: 'GiB-months', currency: 'USD', costCents: 4 },
          { key: 'agent', quantity: 1, unit: 'checkpoints', currency: null, costCents: 1927 },
        ],
      },
    });
    expect(content).toMatch(language === 'fr' ? /0,04\s*USD/ : /USD\s*0\.04/);
    expect(content).toMatch(/19[,.]31 \(devise indéterminée\)|19[,.]31 \(currency unknown\)/);
    expect(content).not.toMatch(/€|EUR/);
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
    expect(content).toMatch(/devise indéterminée|currency unknown/);
    expect(content).not.toMatch(/€|EUR|USD/);
    expect(content).toMatch(/par projet|by project/);
    expect(content).toMatch(shadow ? /non facturée|not charged/ : /indéterminé|unknown/);
  });
});
