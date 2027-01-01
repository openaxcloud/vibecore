/**
 * @vitest-environment jsdom
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotificationFeedSection, PreferencesMatrixSection } from './notifications';
import { TopBarNotifications } from '~/components/dashboard/SaaSLayout';
import type { SupportedLanguage } from '~/lib/i18n/language';
import { createI18nInstance } from '~/lib/i18n/runtime';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const initialMatrix = {
  security: { email: true, inApp: true },
  billing: { email: true, inApp: true },
  deployments: { email: true, inApp: true },
  team: { email: true, inApp: true },
  system: { email: true, inApp: true },
};

function renderDataRoute(element: React.ReactNode, language: SupportedLanguage = 'en') {
  const router = createMemoryRouter([
    {
      path: '/',
      element,
    },
  ]);

  render(
    <I18nextProvider i18n={createI18nInstance(language)}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
}

describe('notification async action recovery', () => {
  it('renders the notification matrix in professional French', async () => {
    renderDataRoute(<PreferencesMatrixSection initial={{ matrix: initialMatrix }} />, 'fr');

    expect(await screen.findByRole('heading', { name: 'Préférences de notification' })).toBeTruthy();
    expect(screen.getByText('Événements de sécurité')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Alertes de facturation via Dans l’application' })).toBeTruthy();
  });

  it('reverts a failed preference save and retries the intended matrix', async () => {
    const intendedMatrix = {
      ...initialMatrix,
      billing: { ...initialMatrix.billing, inApp: false },
    };
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('network unavailable'))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    renderDataRoute(<PreferencesMatrixSection initial={{ matrix: initialMatrix }} />);

    const billingInApp = await screen.findByRole('switch', { name: 'Billing alerts via In-app' });
    expect(billingInApp.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(billingInApp);

    expect(await screen.findByRole('heading', { name: 'Preferences were not saved' })).toBeTruthy();
    expect(billingInApp.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Billing alerts')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Preferences were not saved' })).toBeNull());
    expect(billingInApp.getAttribute('aria-checked')).toBe('false');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/user/preferences');

    const retryBody = JSON.parse(String((fetchMock.mock.calls[1]?.[1] as RequestInit | undefined)?.body)) as {
      preferences: { notifications: { matrix: typeof intendedMatrix } };
    };
    expect(retryBody.preferences.notifications.matrix).toEqual(intendedMatrix);
  });

  it('keeps the inbox visible and retries a failed mark-all request', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('network unavailable'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, unreadCount: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    renderDataRoute(
      <NotificationFeedSection
        unavailable={false}
        feed={{
          unreadCount: 1,
          notifications: [
            {
              id: 'notification-1',
              category: 'security',
              title: 'New sign-in',
              body: 'A new browser signed in to your account.',
              linkUrl: null,
              read: false,
              readAt: null,
              createdAt: '2026-07-14T12:00:00.000Z',
            },
          ],
        }}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Mark all as read' }));

    expect(await screen.findByRole('heading', { name: 'Notifications were not marked as read' })).toBeTruthy();
    expect(screen.getByText('New sign-in')).toBeTruthy();

    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry.className).toContain('min-h-[44px]');
    fireEvent.click(retry);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Notifications were not marked as read' })).toBeNull(),
    );
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/notifications/read-all');
  });

  it('restores an unread row and offers retry when mark-read fails', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('network unavailable'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, unreadCount: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    renderDataRoute(
      <NotificationFeedSection
        unavailable={false}
        feed={{
          unreadCount: 1,
          notifications: [
            {
              id: 'notification/1',
              category: 'deployments',
              title: 'Deployment finished',
              body: null,
              linkUrl: '/projects/project-1/deployments',
              read: false,
              readAt: null,
              createdAt: '2026-07-14T12:00:00.000Z',
            },
          ],
        }}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Mark read' }));

    expect(await screen.findByRole('heading', { name: 'Notification was not marked as read' })).toBeTruthy();
    expect(screen.getByLabelText('Unread')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Notification was not marked as read' })).toBeNull(),
    );
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/notifications/notification%2F1/read');
  });
});

it.each(['Mark read', 'Mark all as read'])(
  'keeps unread state until confirmation and ignores stale %s',
  async (action) => {
    let finish!: (response: Response) => void;

    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => pending),
    );

    function makeFeed(title: string) {
      return {
        unreadCount: 1,
        notifications: [
          {
            id: 'same-id',
            title,
            category: 'system',
            body: null,
            linkUrl: null,
            createdAt: '2026-07-14T12:00:00.000Z',
            readAt: null,
            read: false,
          },
        ],
      };
    }

    let replaceFeed!: () => void;

    function Inbox() {
      const [feed, setFeed] = useState(() => makeFeed('First feed'));
      replaceFeed = () => setFeed(makeFeed('Next feed'));

      return <NotificationFeedSection unavailable={false} feed={feed} />;
    }

    renderDataRoute(<Inbox />);
    fireEvent.click(await screen.findByRole('button', { name: action }));
    expect(screen.getByLabelText('Unread')).toBeTruthy();
    expect(screen.getByText('1')).toBeTruthy();

    act(() => replaceFeed());
    await screen.findByText('Next feed');
    await act(async () => {
      finish(Response.json({ ok: true, unreadCount: 0 }));
      await pending;
    });

    expect(screen.getByLabelText('Unread')).toBeTruthy();
    expect(screen.getByText('1')).toBeTruthy();
    expect((screen.getByRole('button', { name: action }) as HTMLButtonElement).disabled).toBe(false);
  },
);

it('refreshes the bell immediately after individual and bulk inbox reads', async () => {
  let unreadCount = 2;

  const notifications = ['First', 'Second'].map((title, index) => ({
    id: String(index),
    title,
    read: false,
    category: 'system',
    body: null,
    linkUrl: null,
    createdAt: '2026-07-14T12:00:00.000Z',
    readAt: null,
  }));

  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/api/notifications') {
      return Response.json({ notifications, unreadCount });
    }

    return Response.json({ ok: true, unreadCount: --unreadCount });
  });

  renderDataRoute(
    <>
      <TopBarNotifications />
      <NotificationFeedSection unavailable={false} feed={{ notifications, unreadCount }} />
    </>,
  );

  await screen.findByRole('button', { name: 'Notifications (2 unread)' });
  fireEvent.click(screen.getAllByRole('button', { name: 'Mark read' })[0]);
  await screen.findByRole('button', { name: 'Notifications (1 unread)' });
  fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
  await screen.findByRole('button', { name: 'Notifications' });
});

it('refreshes the bell once when the inbox recovers after a retry', async () => {
  const feed = { notifications: [], unreadCount: 0 };

  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ unavailable: true }))
    .mockResolvedValueOnce(Response.json(feed));
  vi.stubGlobal('fetch', fetchMock);

  let setUnavailable: (value: boolean) => void;

  function Inbox() {
    const [unavailable, update] = useState(true);
    setUnavailable = update;

    return (
      <>
        <TopBarNotifications />
        <NotificationFeedSection unavailable={unavailable} feed={feed} />
      </>
    );
  }

  renderDataRoute(<Inbox />);
  await screen.findByRole('button', { name: 'Notifications unavailable' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  act(() => setUnavailable(false));
  await screen.findByRole('button', { name: 'Notifications' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([
  [1, '1 non lue'],
  [2, '2 non lues'],
  [1000000, '1000000 non lues'],
] as const)('inflects the French bell label for %i unread', async (unreadCount, label) => {
  vi.stubGlobal('fetch', async () => Response.json({ notifications: [], unreadCount }));
  renderDataRoute(<TopBarNotifications />, 'fr');
  await screen.findByRole('button', { name: `Notifications (${label})` });
});

it.each([false, true])('distinguishes an empty inbox from an outage (unavailable=%s)', async (unavailable) => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  renderDataRoute(<NotificationFeedSection unavailable={unavailable} feed={{ notifications: [], unreadCount: 0 }} />);

  const empty = 'No notifications yet';
  const outage = 'Notification inbox could not load';
  expect(await screen.findByText(unavailable ? outage : empty)).toBeTruthy();
  expect(screen.queryByText(unavailable ? empty : outage)).toBeNull();
  expect(Boolean(screen.queryByRole('button', { name: 'Try again' }))).toBe(unavailable);
  expect(screen.queryByRole('button', { name: 'Mark all as read' })).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('displays both states and retains the body after confirming a single read', async () => {
  const row = {
    id: 'new',
    category: 'system',
    title: 'Scheduled maintenance',
    body: 'The test workspace will restart.',
    linkUrl: '/projects/test',
    createdAt: '2026-07-14T12:00:00.000Z',
    read: false,
    readAt: null,
  };

  const older = { ...row, id: 'old', title: 'Welcome', body: null, linkUrl: null, read: true, readAt: row.createdAt };
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ ok: true, unreadCount: 0 }));
  vi.stubGlobal('fetch', fetchMock);
  renderDataRoute(
    <NotificationFeedSection unavailable={false} feed={{ notifications: [row, older], unreadCount: 1 }} />,
  );

  expect(await screen.findByText(row.title)).toBeTruthy();
  expect(screen.getByText(older.title)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'View' }).getAttribute('href')).toBe(row.linkUrl);
  expect(screen.getByLabelText('Unread')).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Mark read' }));
  expect(await screen.findByText('You are all caught up.')).toBeTruthy();
  expect(screen.queryByLabelText('Unread')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Mark read' })).toBeNull();
  expect(screen.getByText(row.body)).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith('/api/notifications/new/read', expect.objectContaining({ method: 'POST' }));
});

it('saves only the selected in-app change and displays the returned fixture on remount', async () => {
  const matrix = { ...initialMatrix, billing: { ...initialMatrix.billing, inApp: false } };
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ preferences: { notifications: { matrix } } }));
  vi.stubGlobal('fetch', fetchMock);
  renderDataRoute(<PreferencesMatrixSection initial={{ matrix: initialMatrix }} />);

  const name = 'Billing alerts via In-app';
  const billing = await screen.findByRole('switch', { name });

  expect(billing.getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('switch', { name: /Security events via Email/ }).hasAttribute('disabled')).toBe(true);
  await act(async () => {
    fireEvent.click(billing);
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/user/preferences',
    expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ preferences: { notifications: { matrix } } }),
    }),
  );
  expect(billing.getAttribute('aria-checked')).toBe('false');
  cleanup();
  renderDataRoute(<PreferencesMatrixSection initial={{ matrix }} />);
  expect((await screen.findByRole('switch', { name })).getAttribute('aria-checked')).toBe('false');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
