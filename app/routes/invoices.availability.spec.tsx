/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from '@testing-library/react';
import { Request as FetchRequest } from 'node-fetch';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import InvoicesPage from './invoices';
import { createI18nInstance } from '~/lib/i18n/runtime';

vi.mock('~/components/enterprise/EnterpriseFormPage', () => ({
  EnterpriseFormPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const hosted = {
  id: 'hosted',
  number: 'TEST-OPEN',
  status: 'open',
  amountDueCents: 100,
  amountPaidCents: 0,
  currency: 'usd',
  hostedInvoiceUrl: 'https://invoice.example.invalid/detail',
  invoicePdf: null,
};

describe.each(['fr', 'en'] as const)('read-only invoices in %s', (language) => {
  it.each([null, '', '   ', 'https://pdf.example.invalid/sample.pdf'])(
    'offers an archive only with a PDF (%s)',
    async (invoicePdf) => {
      vi.stubGlobal('Request', FetchRequest);

      const router = createMemoryRouter(
        [
          {
            path: '/invoices',
            Component: InvoicesPage,
            HydrateFallback: () => null,
            loader: () => ({
              language,
              stripeConfigured: true,
              invoices: [
                hosted,
                {
                  ...hosted,
                  id: 'second',
                  number: 'TEST-SECOND',
                  status: 'paid',
                  amountPaidCents: 100,
                  hostedInvoiceUrl: null,
                  invoicePdf,
                },
              ],
            }),
          },
        ],
        { initialEntries: ['/invoices'] },
      );
      render(
        <I18nextProvider i18n={createI18nInstance(language)}>
          <RouterProvider router={router} />
        </I18nextProvider>,
      );

      try {
        const [first, second] = await screen.findAllByRole('listitem');
        const view = language === 'fr' ? 'Consulter' : 'View';
        const hostedLink = within(first).getByRole('link', { name: view });
        expect(hostedLink.getAttribute('href')).toBe(hosted.hostedInvoiceUrl);
        expect(hostedLink.getAttribute('target')).toBe('_blank');
        expect(hostedLink.getAttribute('rel')).toContain('noreferrer');

        const archive = document.querySelector('a[href="/invoices/download"]');

        if (invoicePdf?.trim()) {
          expect(archive?.textContent).toBe(
            language === 'fr' ? 'Télécharger les PDF disponibles (.zip)' : 'Download available PDFs (.zip)',
          );
          expect(within(second).getByRole('link', { name: view }).getAttribute('href')).toBe(invoicePdf);
        } else {
          expect(archive).toBeNull();
        }
      } finally {
        router.dispose();
      }
    },
  );
});
