// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { keepComposerFocus } from './composer-pointer';

afterEach(cleanup);

it('preserves desktop typing on return to latest without changing Send or keyboard focus', () => {
  const { getByRole } = render(
    <div className="bolt-project-chatbox">
      <textarea defaultValue="draft" />
      <button type="button" onMouseDown={keepComposerFocus}>
        Send
      </button>
      <button type="button" className="bolt-agent-scroll-to-bottom" onMouseDown={keepComposerFocus}>
        Latest
      </button>
    </div>,
  );

  const latest = getByRole('button', { name: 'Latest' });
  const send = getByRole('button', { name: 'Send' });
  const box = getByRole('textbox');

  send.focus();
  expect(fireEvent.mouseDown(latest)).toBe(true);
  box.focus();
  expect(fireEvent.mouseDown(send)).toBe(true);
  expect(fireEvent.mouseDown(latest, { button: 2 })).toBe(true);
  expect(fireEvent.mouseDown(latest)).toBe(false);
  latest.focus();
  expect(document.activeElement).toBe(latest);
});
