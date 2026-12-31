// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import LandingOptimized from './LandingOptimized';

const { toast, navigate } = vi.hoisted(() => ({ toast: vi.fn(), navigate: vi.fn() }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'fr' } }) }));

// Use a fragment so jsdom can observe the assignment without leaving the test document.
vi.mock('~/utils/origine-application', () => ({ origineDeLApplication: () => '#app' }));
vi.mock('~/components/IdeaGallery', () => ({ IdeaGallery: () => null, useIdeaPicker: () => ({}) }));
vi.mock('~/components/marketing/ecode-exact/landing/DeferredSections', () => ({ DeferredSections: () => null }));
vi.mock('~/components/marketing/ecode-exact/EcodeExactShell', () => ({
  EcodeExactPublicShell: ({ children }: PropsWithChildren) => <div>{children}</div>,
}));
vi.mock('~/components/marketing/ecode-exact/EcodeExactUi', () => ({
  Badge: 'span',
  Button: 'button',
  useWouterLocation: () => ['', navigate],
}));
vi.mock('~/components/marketing/ecode-exact/EcodeExactLandingControls', () => ({
  useStaticTemplatesQuery: () => ({}),
  useEcodeToast: () => ({ toast }),
  BuildModeSelector: ({ open, onSelectMode }: { open: boolean; onSelectMode: (mode: string) => void }) =>
    open ? (
      <button
        onClick={() => {
          onSelectMode('full-app');
          onSelectMode('full-app');
        }}
      >
        Full app
      </button>
    ) : null,
}));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  window.history.replaceState(null, '', window.location.pathname);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function submit() {
  fireEvent.click(screen.getByTestId('button-build-now'));
  fireEvent.click(screen.getByText('Full app'));
}

it.each([502, 429, 'transport', 'negative', 'malformed'])(
  'preserves the draft after %s and permits one retry',
  async (failure) => {
    const post = vi.fn();

    if (failure === 'transport') {
      post.mockRejectedValueOnce(new TypeError('offline'));
    } else {
      post.mockResolvedValueOnce({
        ok: typeof failure !== 'number',
        status: typeof failure === 'number' ? failure : 200,
        json: async () => JSON.parse(failure === 'malformed' ? '<html>' : '{"ok":false}'),
      });
    }

    post.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal('fetch', post);
    sessionStorage.setItem('pendingAppDescription', 'previous');
    render(<LandingOptimized />);

    const field = screen.getByTestId('input-app-description') as HTMLTextAreaElement;
    const draft = '  Synthetic idea  ';

    fireEvent.change(field, { target: { value: draft } });
    submit();
    expect((await screen.findByRole('alert')).textContent).toContain('Réessayez');
    expect(field.value).toBe(draft);
    expect(field.readOnly).toBe(false);
    expect(sessionStorage.getItem('ecode.landing.idea-draft')).toBe(draft);
    expect(sessionStorage.getItem('pendingAppDescription')).toBe('previous');
    expect(post).toHaveBeenCalledTimes(1);
    expect(toast).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');

    submit();
    await waitFor(() => expect(window.location.hash).toBe('#app/projects/new'));
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1]).toEqual(post.mock.calls[0]);
    expect(post).toHaveBeenCalledWith(
      '/api/relais-idee',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ idea: draft.trim(), mode: 'full-app' }),
      }),
    );
    expect(toast).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(field.value).toBe('');
    expect(sessionStorage.getItem('ecode.landing.idea-draft')).toBeNull();
    expect(sessionStorage.getItem('pendingAppDescription')).toBeNull();
  },
);
