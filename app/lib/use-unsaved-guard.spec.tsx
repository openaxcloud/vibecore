/** @vitest-environment jsdom */
import { createRequire } from 'node:module';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { createMemoryRouter, Link, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { useUnsavedChangesGuard } from './use-unsaved-guard';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('keeps an already blocked departure cancellable when the dirty input clears', async () => {
  const { transferableAbortController } = createRequire(import.meta.url)('node:util') as typeof import('node:util');
  vi.stubGlobal('AbortController', transferableAbortController().constructor);

  let updateDirty: (value: boolean) => void;

  function Editor() {
    const [dirty, setDirty] = useState(true);
    updateDirty = setDirty;

    const blocker = useUnsavedChangesGuard(dirty);

    return (
      <>
        <Link to="/projects">Back</Link>
        {blocker.state === 'blocked' && <button onClick={blocker.reset}>Cancel</button>}
      </>
    );
  }

  const router = createMemoryRouter([
    { path: '/', element: <Editor /> },
    { path: '/projects', element: <p>Project list</p> },
  ]);
  render(<RouterProvider router={router} />);
  fireEvent.click(screen.getByText('Back'));

  const cancel = await screen.findByText('Cancel');
  act(() => updateDirty(false));
  expect(screen.getByText('Cancel')).toBe(cancel);
  fireEvent.click(cancel);
  expect(router.state.location.pathname).toBe('/');
  fireEvent.click(screen.getByText('Back'));
  await screen.findByText('Project list');
});
