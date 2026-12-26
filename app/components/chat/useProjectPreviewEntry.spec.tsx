// @vitest-environment jsdom
import { cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { hasStandaloneBody, useProjectPreviewEntry } from './useProjectPreviewEntry';

afterEach(cleanup);

const entry = { scope: 'example', ready: true, explicit: false, pristine: true, available: false };

it('waits for a live port and restored layout, then opens once per scope', () => {
  const open = vi.fn();
  const { rerender } = renderHook((state) => useProjectPreviewEntry(state, open), { initialProps: entry });
  expect(open).not.toHaveBeenCalled();
  rerender({ ...entry, ready: false, available: true });
  expect(open).not.toHaveBeenCalled();
  rerender({ ...entry, available: true });
  rerender(entry);
  rerender({ ...entry, available: true });
  expect(open).toHaveBeenCalledTimes(1);
  rerender({ ...entry, scope: 'next', available: true });
  expect(open).toHaveBeenCalledTimes(2);
});

it.each(['explicit', 'custom', 'pointer', 'keyboard'])('does not replace a user choice (%s)', (choice) => {
  const open = vi.fn();

  const { rerender } = renderHook((state) => useProjectPreviewEntry(state, open), {
    initialProps: { ...entry, explicit: choice === 'explicit', pristine: choice !== 'custom' },
  });

  if (choice === 'pointer') {
    fireEvent.pointerDown(document.body);
  }

  if (choice === 'keyboard') {
    fireEvent.keyDown(document.body, { key: 'Tab' });
  }

  rerender({ ...entry, available: true });
  expect(open).not.toHaveBeenCalled();
});

it.each([
  '',
  '<title>Empty</title>',
  '<style>body{color:red}</style>',
  '<div hidden>placeholder</div>',
  '<h1>Wait</h1><script src="/src/main.js"></script>',
  '<h1>Wait</h1><script type=module>import "./app.js"</script>',
  '<meta http-equiv="refresh" content="1"><h1>Redirect</h1>',
  '<iframe src="about:blank"></iframe>',
])('does not adopt an empty or dependent document: %s', (html) => {
  expect(hasStandaloneBody(html)).toBe(false);
});

it('inspects the body without executing the project', () => {
  const run = vi.fn();
  vi.stubGlobal('previewProbe', run);

  try {
    expect(hasStandaloneBody('<title>Counter</title><button>0</button><script>previewProbe()</script>')).toBe(true);
    expect(run).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
