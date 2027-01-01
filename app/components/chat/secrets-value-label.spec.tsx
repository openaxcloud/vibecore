/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectSecretsPanel } from './ProjectSecretsPanel';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('~/lib/reveler-un-secret', () => ({ revelerUnSecret: vi.fn() }));
afterEach(cleanup);

it.each([
  ['fr', 'Valeur'],
  ['en', 'Value'],
])('associates the %s value label with the masked input', (language, label) => {
  const view = render(
    <ProjectSecretsPanel language={language} busy={false} data={{ secrets: [] }} onSubmit={vi.fn()} />,
  );
  fireEvent.click(view.getByTestId('secrets-new'));

  const field = view.getByTestId('secrets-form-value') as HTMLInputElement;
  expect(field.type).toBe('password');
  expect(field.labels?.item(0)?.textContent).toBe(label);
});
