/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatBoxModeDropdown } from './ChatBoxModeDropdown';
import { useKeybindings } from '~/lib/hooks/useKeybindings';
import { defaultProjectKeybindings } from '~/lib/keybindings';

afterEach(cleanup);

it.each(['trigger', 'menu', 'body'])('owns the first Escape with focus on %s and restores the trigger', (focus) => {
  const runAction = vi.fn();
  const setAgentMode = vi.fn();

  function Harness() {
    useKeybindings({ bindings: defaultProjectKeybindings, getContext: () => ({}), runAction });

    return (
      <div className="bolt-responsive-ide-mobile">
        <ChatBoxModeDropdown agentMode="agent" setAgentMode={setAgentMode} />
      </div>
    );
  }

  render(<Harness />);

  const trigger = screen.getByRole('button');
  trigger.focus();
  fireEvent.click(trigger);

  const menu = screen.getByRole('menu');
  expect(trigger.parentElement?.contains(menu)).toBe(false);

  if (focus === 'menu') {
    within(menu).getAllByRole('menuitemradio')[1].focus();
  } else if (focus === 'body') {
    trigger.blur();
  }

  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);
  expect(setAgentMode).not.toHaveBeenCalled();
  expect(runAction).not.toHaveBeenCalled();

  fireEvent.keyDown(trigger, { key: 'Escape' });
  expect(runAction.mock.calls.map(([action]) => action)).toEqual(['overlay.close']);
});
