// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PreviewRuntimeBadge } from './PreviewRuntimeBadge';
import { baseChatAstEn, baseChatAstFr } from '~/lib/i18n/catalogs/base-chat-ast';
import { chatEn, chatFr } from '~/lib/i18n/catalogs/chat';

let copy: Record<string, string>;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values: Record<string, string> = {}) => copy[key].replace(/{(\w+)}/g, (_, name) => values[name]),
  }),
}));

afterEach(cleanup);

it.each(['fr', 'en'])('keeps one status through a refused retry and recovery (%s)', (language) => {
  const fr = language === 'fr';
  copy = fr ? { ...baseChatAstFr, ...chatFr } : { ...baseChatAstEn, ...chatEn };

  const open = vi.fn();

  const props = {
    language,
    workspaceStatus: 'running',
    previews: [],
    stopped: false,
    workspaceLoading: false,
    onClick: open,
  };
  const view = (status: string, overrides: Partial<React.ComponentProps<typeof PreviewRuntimeBadge>> = {}) => (
    <PreviewRuntimeBadge
      {...props}
      previewServerState={{ status, error: status === 'error' ? 'Procfile' : undefined }}
      {...overrides}
    />
  );

  const { rerender } = render(view('error'));
  const button = screen.getByRole('button');
  button.focus();

  function check(status: string) {
    const prefix = (fr ? 'Ouvrir l’aperçu' : 'Open preview') + ' | ' + status + ' | ';
    const label = button.getAttribute('aria-label')!;
    expect(label.startsWith(prefix), label).toBe(true);
    expect(button.title.startsWith(label + ' | '), button.title).toBe(true);
    expect(document.activeElement).toBe(button);
  }

  const blocked = fr ? 'Bloqué' : 'Blocked';
  const starting = fr ? 'Démarrage' : 'Starting';
  const unknown = fr ? 'Inconnu' : 'Unknown';
  const stopped = fr ? 'Arrêté' : 'Stopped';
  check(blocked);
  expect(button.title).toContain('Procfile');
  expect(button.textContent).toContain(fr ? 'Aucun port' : 'No port');
  fireEvent.click(button);
  expect(open).toHaveBeenCalledOnce();
  rerender(view('starting'));
  check(starting);
  rerender(view('error'));
  check(blocked);
  expect(button.title).toContain('Procfile');
  rerender(view('idle', { workspaceError: 'offline' }));
  check(fr ? 'Erreur' : 'Error');
  rerender(view('idle'));
  check(unknown);
  rerender(view('running'));
  check(unknown);
  rerender(view('idle', { workspaceStatus: undefined }));
  check(unknown);
  rerender(view('idle', { workspaceLoading: true }));
  check(starting);
  rerender(view('error', { workspaceLoading: true }));
  check(blocked);
  rerender(view('stopping'));
  check(fr ? 'Arrêt en cours' : 'Stopping');
  rerender(view('static'));
  check(fr ? 'Statique' : 'Static');
  rerender(view('idle', { workspaceStatus: 'starting' }));
  check(starting);
  rerender(view('idle', { workspaceStatus: 'stopped' }));
  check(stopped);

  const port = { port: 5173, baseUrl: 'https://preview.example.test', ready: true };
  rerender(view('starting', { stopped: true, previews: [port] }));
  check(stopped);
  expect(button.title).not.toMatch(/5173|starting|démarrage|\bactive|\bactif/i);
  rerender(view('running', { previews: [{ ...port, serving: false }] }));
  check(unknown);
  expect(button.title).not.toMatch(/5173|\bactive|\bactif/i);
  rerender(view('error', { previews: [port] }));
  check(fr ? 'Actif' : 'Running');
  expect(button.title).toContain('5173');
  expect(button.title).not.toContain('Procfile');
  expect(open).toHaveBeenCalledOnce();
});
