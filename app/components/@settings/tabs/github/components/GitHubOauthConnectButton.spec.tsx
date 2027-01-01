/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line no-restricted-imports -- Test the real API URL builder outside the web app alias.
import {
  githubConnector,
  resolveGithubCredentials,
} from '../../../../../../services/api/src/integrations/providers/github';
import { GitHubOauthConnectButton } from './GitHubOauthConnectButton';
import { action } from '~/routes/api.integrations.oauth.$provider.connect';

const mocks = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  initializeGitHubConnection: vi.fn(),
  logError: vi.fn(),
  logSystem: vi.fn(),
}));

vi.mock('~/lib/enterprise-api.server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/lib/enterprise-api.server')>()),
  apiRequest: mocks.apiRequest,
}));

let language = 'en';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language, resolvedLanguage: language } }),
}));

vi.mock('~/lib/stores/github', () => ({
  initializeGitHubConnection: mocks.initializeGitHubConnection,
}));

vi.mock('~/lib/stores/logs', () => ({
  logStore: {
    logError: mocks.logError,
    logSystem: mocks.logSystem,
  },
}));

describe('GitHubOauthConnectButton', () => {
  beforeEach(() => {
    language = 'en';
    mocks.initializeGitHubConnection.mockReset();
    mocks.logError.mockReset();
    mocks.logSystem.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([true, false])('starts account authorization only when configured (%s)', async (configured) => {
    language = 'fr';

    const redirectUri = 'https://fixture.invalid/integrations/oauth/github/callback';

    const credentials = resolveGithubCredentials(
      configured
        ? {
            INTEGRATION_GITHUB_CLIENT_ID: 'fixture-client',
            INTEGRATION_GITHUB_CLIENT_SECRET: 'fixture-only',
            INTEGRATION_GITHUB_REDIRECT_URI: redirectUri,
          }
        : {},
    );

    const path = '/api/integrations/oauth/github/connect';
    const open = vi.spyOn(window, 'open').mockReturnValue({ closed: false } as Window);

    // Simulate the upstream service and browser boundaries. Never open the URL or process a callback.
    mocks.apiRequest.mockReset().mockImplementationOnce(async () => {
      if (!credentials) {
        throw Response.json({ code: 'PROVIDER_NOT_CONFIGURED' }, { status: 503 });
      }

      return {
        provider: 'github',
        authorizationUrl: githubConnector.buildAuthorizeUrl!({ credentials, state: 'fixture-state' }),
      };
    });

    const localFetch = vi.fn((url: string, init: RequestInit) =>
      action({
        request: new Request(new URL(url, 'https://fixture.invalid'), init),
        params: { provider: 'github' },
        context: {},
      } as never),
    );
    vi.stubGlobal('fetch', localFetch);
    render(<GitHubOauthConnectButton />);

    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Se connecter à GitHub (OAuth)' });
    fireEvent.click(button);

    if (configured) {
      await waitFor(() => expect(open).toHaveBeenCalledTimes(1));

      const url = new URL(String(open.mock.calls[0][0]));
      expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
      expect(url.searchParams.get('client_id')).toBe('fixture-client');
      expect(url.searchParams.get('redirect_uri')).toBe(redirectUri);
      expect(url.searchParams.get('state')).toBe('fixture-state');
      expect(screen.getByRole('status').textContent).toContain('En attente de l’autorisation GitHub');
      expect(button.disabled).toBe(true);
    } else {
      expect((await screen.findByRole('alert')).textContent).toContain('Impossible de lancer');
      expect(open).not.toHaveBeenCalled();
      expect(screen.queryByRole('status')).toBeNull();
      expect(button.disabled).toBe(false);
      expect(mocks.logError).toHaveBeenCalledWith(expect.any(String), {
        status: 503,
        code: 'OAUTH_PROVIDER_NOT_CONFIGURED',
      });
    }

    expect(localFetch).toHaveBeenCalledTimes(1);
    expect(localFetch).toHaveBeenCalledWith(path, expect.objectContaining({ method: 'POST', body: '{}' }));
    expect(mocks.apiRequest).toHaveBeenCalledWith(
      expect.any(Request),
      path,
      expect.objectContaining({ method: 'POST' }),
    );
    expect(mocks.initializeGitHubConnection).not.toHaveBeenCalled();
    expect(mocks.logSystem).not.toHaveBeenCalled();
  });

  it('renders the OAuth action in French', () => {
    language = 'fr';

    render(<GitHubOauthConnectButton />);

    expect(screen.getByRole('button', { name: 'Se connecter à GitHub (OAuth)' })).toBeTruthy();
    expect(screen.queryByText('Connect with GitHub (OAuth)')).toBeNull();
  });

  it('shows a localized waiting state while authorization starts', async () => {
    language = 'fr';
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => undefined)),
    );

    render(<GitHubOauthConnectButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Se connecter à GitHub (OAuth)' }));

    expect((await screen.findByRole('status')).textContent).toContain('En attente de l’autorisation GitHub…');
  });

  it('masks a raw API error and logs only its non-secret code', async () => {
    language = 'fr';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: vi.fn().mockResolvedValue({ code: 'oauth_denied', error: 'secret=github_pat_private' }),
      }),
    );

    render(<GitHubOauthConnectButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Se connecter à GitHub (OAuth)' }));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Impossible de lancer l’autorisation GitHub. Réessayez.',
    );
    expect(screen.queryByText(/github_pat_private/u)).toBeNull();
    expect(mocks.logError).toHaveBeenCalledWith('GitHub OAuth flow failed to start', {
      code: 'oauth_denied',
      status: 401,
    });
  });

  it('masks an error message received from the OAuth popup', async () => {
    language = 'fr';

    render(<GitHubOauthConnectButton />);
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: window.location.origin,
        data: {
          type: 'e-code.connector.connection.failed',
          provider: 'github',
          errorCode: 'provider_denied',
          errorMessage: 'Raw English provider failure secret=abc',
        },
      }),
    );

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'Impossible d’établir la connexion OAuth à GitHub. Réessayez.',
      ),
    );
    expect(screen.queryByText(/Raw English provider failure/u)).toBeNull();
  });
});
