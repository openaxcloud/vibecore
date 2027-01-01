/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TopBarNotifications } from './SaaSLayout';
import { createI18nInstance } from '~/lib/i18n/runtime';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(language: 'fr' | 'en', response: Response) {
  if (typeof ResizeObserver === 'undefined') {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
  }

  vi.stubGlobal('fetch', async () => response.clone());
  const router = createMemoryRouter([{ path: '/', element: <TopBarNotifications /> }]);

  render(
    <I18nextProvider i18n={createI18nInstance(language)}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
}

const panel = 'topbar-notifications-popover';

describe.each([
  {
    language: 'fr',
    single: 'Notifications (1 non lue)',
    many: 'Notifications (10 non lues)',
    marker: 'Non lue',
    empty: 'Vous êtes à jour.',
    unavailable: 'Notifications indisponibles',
    error: 'Impossible de charger les notifications',
    retry: 'Réessayer',
    all: 'Afficher toutes les notifications',
  },
  {
    language: 'en',
    single: 'Notifications (1 unread)',
    many: 'Notifications (10 unread)',
    marker: 'Unread',
    empty: 'You are all caught up.',
    unavailable: 'Notifications unavailable',
    error: 'Notifications could not load',
    retry: 'Try again',
    all: 'View all notifications',
  },
] as const)('notification presentation ($language)', (copy) => {
  it('opens a mixed list and closes with Escape', async () => {
    const notifications = ['Alpha', 'Beta'].map((title, id) => ({
      id: String(id),
      title,
      read: id === 1,
      createdAt: '2024-01-01T00:00:00Z',
    }));

    mount(copy.language, Response.json({ notifications, unreadCount: 1 }));
    const bell = await screen.findByRole('button', { name: copy.single });
    expect(bell.textContent).toBe('1');
    expect(screen.queryByTestId(panel)).toBeNull();
    fireEvent.click(bell);
    const popup = await screen.findByTestId(panel);
    const rows = within(popup).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Alpha');
    expect(rows[1].textContent).toContain('Beta');
    expect(within(rows[0]).getByLabelText(copy.marker)).toBeTruthy();
    expect(within(rows[1]).queryByLabelText(copy.marker)).toBeNull();
    expect(within(popup).getByRole('link', { name: copy.all })).toBeTruthy();
    fireEvent.keyDown(popup, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId(panel)).toBeNull());
  });

  it('caps the visible count and list while announcing the full count', async () => {
    const notifications = Array.from({ length: 10 }, (_, id) => ({
      id: String(id),
      title: `Item ${id}`,
      read: false,
      createdAt: '2024-01-01T00:00:00Z',
    }));

    mount(copy.language, Response.json({ notifications, unreadCount: 10 }));
    const bell = await screen.findByRole('button', { name: copy.many });
    expect(bell.textContent).toBe('9+');
    fireEvent.click(bell);
    const popup = within(await screen.findByTestId(panel));
    expect(popup.getAllByRole('listitem')).toHaveLength(8);
    expect(popup.getByText('Item 7')).toBeTruthy();
    expect(popup.queryByText('Item 8')).toBeNull();
  });

  it('shows an empty feed without a badge and closes on a second click', async () => {
    mount(copy.language, Response.json({ notifications: [], unreadCount: 0 }));
    const bell = screen.getByRole('button', { name: 'Notifications' });
    fireEvent.click(bell);
    await screen.findByText(copy.empty);
    expect(bell.textContent).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(bell);
    await waitFor(() => expect(screen.queryByTestId(panel)).toBeNull());
  });

  it('distinguishes an initial load failure from an empty list', async () => {
    mount(copy.language, new Response(null, { status: 503 }));
    const bell = await screen.findByRole('button', { name: copy.unavailable });
    expect(bell.textContent).toBe('');
    fireEvent.click(bell);
    const alert = within(await screen.findByRole('alert'));
    expect(alert.getByText(copy.error)).toBeTruthy();
    expect(alert.getByRole('button', { name: copy.retry })).toBeTruthy();
    expect(screen.queryByText(copy.empty)).toBeNull();
  });
});
