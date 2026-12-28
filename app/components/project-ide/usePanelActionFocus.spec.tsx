/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { usePanelActionFocus } from './usePanelActionFocus';

afterEach(cleanup);

function Controls({ busy, closed = false }: { busy: boolean; closed?: boolean }) {
  const capture = usePanelActionFocus(busy);
  return (
    <div role="region" tabIndex={-1} onClickCapture={capture}>
      {!closed && <button disabled={busy}>Save</button>}
      <input />
    </div>
  );
}

it.each(['retry', 'closed', 'moved'])(
  'returns keyboard focus without taking it from another control (%s)',
  (scenario) => {
    const view = render(<Controls busy={false} />);
    const submit = view.getByRole('button');
    submit.focus();
    fireEvent.click(submit);
    view.rerender(<Controls busy />);

    // Chromium drops focus when the busy render disables the submitter.
    submit.blur();

    const field = view.getByRole('textbox');

    if (scenario === 'moved') {
      field.focus();
    }

    view.rerender(<Controls busy={false} closed={scenario === 'closed'} />);
    expect(document.activeElement).toBe(
      scenario === 'moved' ? field : scenario === 'closed' ? view.getByRole('region') : submit,
    );
  },
);
