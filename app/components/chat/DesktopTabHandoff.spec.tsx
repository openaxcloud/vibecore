/** @vitest-environment jsdom */
import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MobileOverlayFocusProvider, useDesktopTabHandoff } from './MobileOverlayFocus';

function Strip({ pane = 'main', panel = 'deployments', disabled = false, selected = true }) {
  const ref = useRef<HTMLDivElement>(null);
  useDesktopTabHandoff(ref);

  return (
    <div ref={ref} data-pane-strip={pane}>
      <div role="tab" aria-selected={selected} aria-label="Publish" data-panel={panel} tabIndex={0}>
        <button aria-label="Close Publish" disabled={disabled}>
          Close
        </button>
      </div>
    </div>
  );
}

function scene(key: string, props: Parameters<typeof Strip>[0] = {}, project = 'p') {
  return (
    <MobileOverlayFocusProvider projectId={project} windowId="one">
      <Strip key={key} {...props} />
    </MobileOverlayFocusProvider>
  );
}

beforeEach(() => {
  window.history.replaceState(null, '', '/?panel=deployments');
  vi.stubGlobal('innerWidth', 1440);
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([new DOMRect()] as unknown as DOMRectList);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('restores the exact action without activating it', () => {
  const ui = render(scene('shell'));
  ui.getByRole('button').focus();
  ui.rerender(scene('live'));
  expect(document.activeElement).toBe(ui.getByRole('button'));
});

it.each([{ pane: 'other' }, { panel: 'editor' }, { disabled: true }, { selected: false }])(
  'never redirects to another action for %j',
  (props) => {
    const ui = render(scene('shell'));
    ui.getByRole('button').focus();
    ui.rerender(scene('live', props));
    expect(document.activeElement).toBe(document.body);
  },
);

it.each(['mobile', 'url', 'scope'])('ignores a change of %s', (change) => {
  const ui = render(scene('shell'));
  ui.getByRole('tab').focus();

  if (change === 'url') {
    window.history.replaceState(null, '', '/?panel=editor');
  }

  if (change === 'mobile') {
    vi.stubGlobal('innerWidth', 390);
  }

  ui.rerender(scene('live', {}, change === 'scope' ? 'q' : 'p'));
  expect(document.activeElement).toBe(document.body);
});
