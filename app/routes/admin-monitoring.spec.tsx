// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import AdminSectionPage, { adminSections } from './admin.$section';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { resolvedLanguage: 'en' } }) }));
vi.mock('~/lib/enterprise-api.server', () => ({}));
vi.mock('~/components/admin/InfrastructurePanel', () => ({}));
vi.mock('~/components/admin/SupportTicketsPanel', () => ({}));
vi.mock('~/components/dashboard/SaaSLayout', () => ({
  LinkButton: () => null,
  AppShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('~/components/admin/MonitoringCharts', () => ({
  CostOverTimeChart: () => null,
  CostByCategoryChart: () => null,
  TokensByProviderChart: () => null,
  CostByOrgChart: () => null,
}));

afterEach(cleanup);
afterEach(() => {
  vi.unstubAllGlobals();
});

const success = {
  costsError: false,
  aiCostCents: 123,
  aiCosts: [{ inputTokens: 5, outputTokens: 7, costCents: 123 }],
  usage: [{ quantity: 8 }],
};

function mount(payload: object) {
  const page = { section: 'monitoring', config: adminSections.monitoring };

  const router = createMemoryRouter(
    [
      {
        id: 'monitor',
        path: '/admin/monitoring',
        Component: AdminSectionPage,
        loader: () => ({ ...page, payload: success }),
      },
    ],
    { initialEntries: ['/admin/monitoring?probe=1'], hydrationData: { loaderData: { monitor: { ...page, payload } } } },
  );
  render(<RouterProvider router={router} />);

  return router;
}

function values() {
  return ['Total AI cost', 'Total tokens', 'Cost records', 'Usage events'].map(
    (label) => screen.getByText(label).nextElementSibling?.textContent,
  );
}

it('preserves successful totals', () => {
  mount(success);
  expect(values()).toEqual([expect.stringContaining('1.23'), '12', '1', '8']);
});

it('preserves a successful empty ledger as zero', () => {
  mount({ costsError: false, aiCostCents: 0, aiCosts: [], usage: [] });
  expect(values()).toEqual([expect.stringContaining('0.00'), '0', '0', '0']);
});

it('keeps an actual zero-cost record visible', () => {
  mount({
    costsError: false,
    aiCostCents: 0,
    aiCosts: [{ costCents: 0, inputTokens: 0, outputTokens: 0 }],
    usage: [{ quantity: 0 }],
  });
  expect(values()).toEqual([expect.stringContaining('0.00'), '0', '1', '0']);
});

it('marks failed totals unknown and recovers without repeating the live probe', async () => {
  // React Router uses Node's Request, which requires a matching AbortSignal.
  const { transferableAbortController } = createRequire(import.meta.url)('node:util') as typeof import('node:util');
  vi.stubGlobal('AbortController', transferableAbortController().constructor);

  const router = mount({ costsError: true, liveProbe: true });
  expect(screen.getByText(/Cost metrics are temporarily unavailable/)).toBeTruthy();
  expect(values()).toEqual(['unknown', 'unknown', 'unknown', 'unknown']);
  fireEvent.click(screen.getByRole('link', { name: 'Retry' }));
  await screen.findByText('12');
  expect(router.state.location.search).toBe('');
  expect(screen.queryByText(/Cost metrics are temporarily unavailable/)).toBeNull();
  expect(values()).toEqual([expect.stringContaining('1.23'), '12', '1', '8']);
});
