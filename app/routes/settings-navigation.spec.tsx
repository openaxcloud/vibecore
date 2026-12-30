/** @vitest-environment jsdom */

import { cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import SettingsRoute from './settings';
import SettingsTabRoute from './settings.$tab';

vi.mock('~/components/@settings/core/ControlPanel', () => ({
  ControlPanel: ({ initialTab, asPage }: { initialTab: string | null; asPage?: boolean }) =>
    asPage ? <h1>{initialTab ?? 'overview'}</h1> : <h2>{initialTab}</h2>,
}));

afterEach(cleanup);

describe('nested settings pages', () => {
  it.each([
    ['/settings', 'overview'],
    ['/settings/connection', 'connections'],
    ['/settings/connections', 'connections'],
    ['/settings/providers', 'cloud-providers'],
    ['/settings/unknown', 'overview'],
  ])('renders one page for %s', async (path, tab) => {
    const router = createMemoryRouter(
      [{ path: '/settings', Component: SettingsRoute, children: [{ path: ':tab', Component: SettingsTabRoute }] }],
      { initialEntries: [path] },
    );

    render(<RouterProvider router={router} />);

    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(tab);
    expect(screen.getAllByRole('heading')).toHaveLength(1);
  });
});
