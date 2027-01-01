/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18nInstance } from '~/lib/i18n/runtime';
import Billing from '~/routes/billing';
import Usage from '~/routes/usage';

vi.mock('~/components/dashboard/SaaSLayout', async (original) => ({
  ...(await original<typeof import('~/components/dashboard/SaaSLayout')>()),
  AppShell: ({ title, children }: { title: string; children: ReactNode }) => (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected fetch');
    }),
  );
});
afterEach(() => {
  cleanup();

  const calls = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllGlobals();
  expect(calls).toBe(0);
});

const period = { periodStart: '2031-05-01T23:30:00-02:00', periodEnd: '2031-05-13T01:00:00+02:00' };

const credits = {
  ...period,
  creditsEnabled: true,
  shadow: false,
  balanceCents: 1713,
  packBalanceCents: 434,
  totalAvailableCents: 2147,
  budgetCapCents: 999999999999,
  paygSpentCents: 127,
  checkpoints: [],
  ledger: [],
  serviceShutdownCents: null,
};

const billing = { plan: { key: 'fixture', name: 'Fixture', monthlyCents: 835 }, usage: [], upgradePrompts: [] };

const breakdown = {
  ...period,
  shadow: false,
  creditsEnabled: true,
  totalCents: 937,
  runtimeMinutes: 0,
  dbActiveHours: 0,
  categories: [{ key: 'compute', label: 'Compute', quantity: 17, unit: 'compute units', costCents: 432 }],
};

describe.each(['fr', 'en'] as const)('Billing / Usage %s', (language) => {
  const fr = language === 'fr';

  function read(component: typeof Billing | typeof Usage, data: object, errorKey?: string) {
    const router = createMemoryRouter([{ id: 'proof', path: '/', Component: component }], {
      hydrationData: {
        loaderData: { proof: { language, usage: [], quotas: {}, billing, credits, breakdown, ...data } },
        actionData: errorKey ? { proof: { errorKey } } : null,
      },
    });
    render(
      <I18nextProvider i18n={createI18nInstance(language)}>
        <RouterProvider router={router} />
      </I18nextProvider>,
    );

    const root = screen.getByRole('main');
    expect(root.querySelector('select,input[type=date],input[type=month],[role=combobox]')).toBeNull();

    return root.textContent!.replace(/\s+/gu, ' ');
  }

  it('marks fallback dates unavailable in Usage', () => {
    const text = read(Usage, {
      breakdown: { ...breakdown, periodStart: '1970-01-01T00:00:00Z', periodEnd: 'invalid' },
    });
    expect(text).toContain(
      fr
        ? 'Utilisation du Date indisponible au Date indisponible (UTC).'
        : 'Usage from Date unavailable to Date unavailable (UTC).',
    );
  });

  it('shows an unavailable balance instead of a false zero for a null total', () => {
    const text = read(Billing, { credits: { ...credits, totalAvailableCents: null } });
    expect(text).not.toContain(fr ? '0,00 €' : '€0.00');
    expect(screen.getAllByText(fr ? 'Indisponible' : 'Unavailable')).toHaveLength(2);
    expect(text).toContain(fr ? '17,13 €' : '€17.13');
    expect(text).toContain(fr ? '4,34 €' : '€4.34');
  });

  it('keeps an explicit zero balance in both summaries', () => {
    const text = read(Billing, { credits: { ...credits, totalAvailableCents: 0 } });
    expect(text.split(fr ? '0,00 €' : '€0.00')).toHaveLength(3);
  });

  it('shows the supplied total independently of a category and uses UTC', () => {
    const text = read(Usage, {});
    expect(text).toContain(fr ? 'Vue d’ensemble de l’utilisation' : 'Usage overview');
    expect(text).toContain(fr ? 'Dépenses par ressource' : 'Spend by resource');
    expect(text).toContain(
      fr ? 'Utilisation du 02 mai 2031 au 12 mai 2031 (UTC).' : 'Usage from 02 May 2031 to 12 May 2031 (UTC).',
    );
    expect(text).toContain(fr ? '9,37 €' : '€9.37');
    expect(text).toContain(fr ? '4,32 €' : '€4.32');
  });

  it('shows the supplied balances, cap, spend, plan and empty lists', () => {
    const text = read(Billing, {});
    expect(text).toContain(fr ? 'Vue d’ensemble de la facturation' : 'Billing overview');
    expect(text).toContain(
      fr
        ? 'Période de facturation : 02 mai 2031 – 12 mai 2031 (UTC)'
        : 'Billing period: 02 May 2031 – 12 May 2031 (UTC)',
    );

    for (const amount of fr
      ? ['17,13 €', '4,34 €', '21,47 €', '9 999 999 999,99 €', '1,27 €', '8,35 €']
      : ['€17.13', '€4.34', '€21.47', '€9,999,999,999.99', '€1.27', '€8.35']) {
      expect(text).toContain(amount);
    }
    expect(text).toContain(fr ? 'Aucun point de contrôle de l’agent' : 'No agent checkpoints yet');
    expect(text).toContain(fr ? 'Aucun événement d’utilisation' : 'No usage events yet');
  });

  it('distinguishes empty spend, quotas and members', () => {
    const text = read(Usage, {
      breakdown: { ...breakdown, categories: [], totalCents: 0 },
      memberLimits: { members: [], limits: [] },
    });
    expect(text).toContain(fr ? 'Aucune dépense mesurée' : 'No metered spend yet');
    expect(text).toContain(fr ? 'Aucune donnée de quota' : 'No quota data');
    expect(text).toContain(
      fr ? 'Aucun membre disponible pour les limites individuelles' : 'No members available for individual limits',
    );
    expect(text).not.toContain('€');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reports failed reads without stale billing amounts', () => {
    const text = read(Billing, { billingAccessLimited: true, creditsUnavailable: true });
    expect(text).toContain(
      fr ? 'Impossible de charger les crédits et l’utilisation' : 'Credits and usage could not load',
    );
    expect(text).not.toMatch(/€|Spend limit updated|limite de dépenses a été mise à jour/);
  });

  it.each([
    { breakdownUnavailable: true, breakdown: null },
    { breakdown: { ...breakdown, totalCents: null } },
    { breakdown: { ...breakdown, categories: [{ ...breakdown.categories[0], costCents: null }] } },
  ])('reports invalid or unavailable spend %#', (data) => {
    const text = read(Usage, data);
    expect(text).toContain(fr ? 'Impossible de charger les dépenses par ressource' : 'Resource spend could not load');
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(text).not.toMatch(/€|No metered spend yet|Aucune dépense mesurée/);
  });

  it('shows only the simulated failure feedback for each form', () => {
    const first = read(Billing, {}, 'billing.feedback.limitFailed');
    expect(first).toContain(
      fr ? 'Impossible de mettre à jour la limite de dépenses' : 'Could not update the spend limit',
    );
    expect(first).not.toMatch(/Spend limit updated|limite de dépenses a été mise à jour/);
    cleanup();

    const second = read(
      Usage,
      { memberLimits: { limits: [], members: [{ userId: 'fixture' }] } },
      'usage.feedback.limitFailed',
    );
    expect(second).toContain(
      fr ? 'Impossible de mettre à jour la limite du membre' : 'Could not update the member limit',
    );
    expect(second).not.toMatch(/Member limit saved|limite du membre a été enregistrée/);
  });
});
