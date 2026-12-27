// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { atom } from 'nanostores';
import { afterEach, expect, it, vi } from 'vitest';
import {
  PreviewRecoveryProvider,
  PreviousPreviewFailure,
  PreviewLanding,
  LocalPreviewFrame,
  PreviewStatusButton,
} from './PreviewRecovery';

afterEach(cleanup);

it('preserves a failure from before mount, even on a late running signal, until acknowledged', () => {
  const state = atom({ status: 'running' });
  const retry = vi.fn();

  const view = (scope: string, visible: boolean) => (
    <PreviewRecoveryProvider scope={scope} state={state}>
      {visible && <PreviousPreviewFailure language="fr" onRetry={retry} />}
    </PreviewRecoveryProvider>
  );

  const ui = render(view('one', false));
  act(() => {
    state.set({ status: 'error', ...{ error: 'private diagnostic' } });
    state.set({ status: 'running' });
  });
  ui.rerender(view('one', true));
  expect(screen.getByRole('alert').textContent).toContain('échoué');
  expect(screen.getByRole('alert').textContent).not.toContain('private diagnostic');
  fireEvent.click(screen.getByRole('button', { name: 'Relancer l’aperçu' }));
  expect(retry).toHaveBeenCalledOnce();
  expect(screen.getByRole('alert')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Masquer cet avertissement' }));
  expect(screen.queryByRole('alert')).toBeNull();
  act(() => {
    state.set({ status: 'error' });
    state.set({ status: 'running' });
  });
  expect(screen.getByRole('alert')).toBeTruthy();
  ui.rerender(view('two', true));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the idle view honest and code opt-in', () => {
  const open = vi.fn();
  const code = vi.fn();
  render(<PreviewLanding language="en" status="idle" available={false} onPreview={open} onCode={code} />);
  expect(screen.getByRole('status').textContent).toContain('No preview');
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'View code' }));
  expect(code).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
  expect(open).toHaveBeenCalledOnce();
});

it('distinguishes stopping, starting and failed attempts without starting a second process', () => {
  const retry = vi.fn();

  const view = (status: string) => (
    <PreviewLanding language="en" status={status} available={false} onPreview={retry} onCode={vi.fn()} />
  );

  const ui = render(view('stopping'));
  expect(screen.getByRole('status').textContent).toContain('Stopping');
  fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
  ui.rerender(view('starting'));
  expect(screen.getByRole('status').textContent).toContain('Starting');
  fireEvent.click(screen.getByRole('button', { name: 'Start preview' }));
  expect(retry).not.toHaveBeenCalled();
  ui.rerender(view('error'));
  expect(screen.getByRole('alert').textContent).toContain('unverified');
  fireEvent.click(screen.getByRole('button', { name: 'Restart preview' }));
  expect(retry).toHaveBeenCalledOnce();
});

it.each([
  ['en', 'No app to preview yet', 'View code'],
  ['fr', 'Pas encore d’application à prévisualiser', 'Voir le code'],
] as const)('keeps code available without offering to run a missing app (%s)', (language, message, codeLabel) => {
  const start = vi.fn();
  const code = vi.fn();
  render(
    <PreviewLanding
      language={language}
      status="idle"
      available={false}
      awaitingFiles
      onPreview={start}
      onCode={code}
    />,
  );
  expect(screen.getByRole('status').textContent).toContain(message);
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: codeLabel }));
  expect(start).not.toHaveBeenCalled();
  expect(code).toHaveBeenCalledOnce();
});

it.each([
  ['en', 'Local preview'],
  ['fr', 'Aperçu local'],
] as const)('identifies mounted local previews separately from server errors in %s', (language, label) => {
  const state = atom({ status: 'error' });
  const open = vi.fn();

  const controls = (count: number) => (
    <PreviewRecoveryProvider scope="trial" state={state}>
      {count > 0 && <LocalPreviewFrame />}
      {count > 1 && <LocalPreviewFrame />}
      <PreviewStatusButton language={language} aria-label="Crashed runtime" title="No server" onClick={open}>
        Unavailable
      </PreviewStatusButton>
    </PreviewRecoveryProvider>
  );

  const { rerender } = render(controls(2));
  const button = screen.getByRole('button', { name: label });
  expect(button.textContent).toContain(label);
  expect(button.title).not.toContain('No server');
  expect(button.textContent).not.toContain('Unavailable');
  fireEvent.click(button);
  expect(open).toHaveBeenCalledOnce();
  rerender(controls(1));
  expect(screen.getByRole('button', { name: label })).toBe(button);
  rerender(controls(0));
  expect(screen.getByRole('button', { name: 'Crashed runtime' }).textContent).toBe('Unavailable');
  expect(state.get().status).toBe('error');
});
