/**
 * @vitest-environment jsdom
 */

import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { Suspense, startTransition, useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MobileCodeEditor } from './index.js';

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });

  Object.defineProperty(HTMLElement.prototype, 'getClientRects', {
    configurable: true,
    value: () => [{ bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0 }],
  });
});

afterEach(() => {
  cleanup();
});

function editorContent(container: HTMLElement) {
  const content = container.querySelector<HTMLElement>('.cm-content');
  expect(content).toBeTruthy();

  return content!;
}

describe('MobileCodeEditor document sync', () => {
  it.each(['BETA0', 'xALPHA0'])('isolates undo and redo across file switches with beta containing %s', (beta) => {
    const onChange = vi.fn();
    const onSave = vi.fn();

    const editor = (filePath: string, value: string, readOnly = false) => (
      <MobileCodeEditor {...{ filePath, value, readOnly, onChange }} onSave={() => onSave(filePath)} />
    );

    const { container, rerender } = render(editor('alpha.txt', 'ALPHA0'));
    const content = editorContent(container);
    const press = (key: string, ctrlKey = false) => fireEvent.keyDown(content, { key, ctrlKey });
    content.focus();
    press('x');
    rerender(editor('alpha.txt', 'xALPHA0'));
    onChange.mockClear();
    rerender(editor('beta.txt', beta));
    press('z', true);
    expect(content.textContent).toBe(beta);
    expect(onChange).not.toHaveBeenCalled();
    press('y');
    expect(content.textContent).toBe('y' + beta);
    press('z', true);
    expect(content.textContent).toBe(beta);

    rerender(editor('alpha.txt', 'xALPHA0', true));
    press('z', true);
    expect(content.textContent).toBe('xALPHA0');
    rerender(editor('alpha.txt', 'xALPHA0'));
    press('z', true);
    expect(content.textContent).toBe('ALPHA0');
    rerender(editor('beta.txt', beta));
    press('y', true);
    expect(content.textContent).toBe('y' + beta);
    press('s', true);
    expect(onSave).toHaveBeenCalledWith('beta.txt');
    rerender(editor('alpha.txt', 'ALPHA0'));
    press('y', true);
    expect(content.textContent).toBe('xALPHA0');

    // A replacement received while beta was inactive invalidates its old offsets.
    rerender(editor('beta.txt', 'replacement'));
    press('z', true);
    expect(content.textContent).toBe('replacement');
  });

  it('keeps redo with its owner across a temporarily unresolved path', () => {
    const { container, rerender } = render(<MobileCodeEditor filePath="alpha.txt" value="A" />);
    const content = editorContent(container);
    content.focus();
    fireEvent.keyDown(content, { key: 'x' });
    fireEvent.keyDown(content, { key: 'z', ctrlKey: true });
    expect(content.textContent).toBe('A');

    rerender(<MobileCodeEditor value="A" />);
    rerender(<MobileCodeEditor filePath="beta.txt" value="A" />);
    fireEvent.keyDown(content, { key: 'y', ctrlKey: true });
    expect(content.textContent).toBe('A');
    rerender(<MobileCodeEditor filePath="alpha.txt" value="A" />);
    fireEvent.keyDown(content, { key: 'y', ctrlKey: true });
    expect(content.textContent).toBe('xA');
  });

  it('preserves local edits when the file path resolves after typing starts', () => {
    const onChange = vi.fn();

    const { container, rerender } = render(
      <MobileCodeEditor value="export const value = 1;" filePath={undefined} onChange={onChange} />,
    );

    const content = editorContent(container);

    content.focus();
    fireEvent.keyDown(content, { key: 'x' });
    expect(content.textContent).toContain('x');

    rerender(<MobileCodeEditor value="export const value = 1;" filePath="src/App.tsx" onChange={onChange} />);

    expect(content.textContent).toContain('x');
  });

  it('accepts whitespace and newline as the first mobile keystrokes', () => {
    const onChange = vi.fn();

    const { container } = render(
      <MobileCodeEditor value="export const value = 1;" filePath="src/App.tsx" onChange={onChange} />,
    );

    const content = editorContent(container);

    content.focus();
    fireEvent.keyDown(content, { key: ' ' });
    fireEvent.keyDown(content, { key: 'Enter' });
    fireEvent.keyDown(content, { key: '/' });
    fireEvent.keyDown(content, { key: '/' });
    fireEvent.keyDown(content, { key: ' ' });
    fireEvent.keyDown(content, { key: 'm' });

    expect(content.textContent).toContain('// m');
    expect(onChange).toHaveBeenCalled();
  });

  it('does not overwrite a fresh local draft with a stale upstream value', () => {
    const onChange = vi.fn();
    const initialValue = 'export const value = 1;';

    const { container, rerender } = render(
      <MobileCodeEditor value={initialValue} filePath="src/App.tsx" onChange={onChange} />,
    );

    const content = editorContent(container);

    content.focus();
    fireEvent.keyDown(content, { key: 'x' });

    const localValue = onChange.mock.lastCall?.[0]?.value as string | undefined;
    expect(localValue).toContain('x');

    rerender(<MobileCodeEditor value={localValue!} filePath="src/App.tsx" onChange={onChange} />);
    rerender(<MobileCodeEditor value={initialValue} filePath="src/App.tsx" onChange={onChange} />);

    expect(content.textContent).toContain('x');
  });

  it('still applies a real file switch after a local edit', () => {
    const onChange = vi.fn();

    const { container, rerender } = render(
      <MobileCodeEditor value="export const value = 1;" filePath="src/App.tsx" onChange={onChange} />,
    );

    const content = editorContent(container);

    content.focus();
    fireEvent.keyDown(content, { key: 'x' });
    expect(content.textContent).toContain('x');

    rerender(<MobileCodeEditor value="body { color: red; }" filePath="src/styles.css" onChange={onChange} />);

    expect(content.textContent).toContain('body { color: red; }');
    expect(content.textContent).not.toContain('x');
  });
});

describe('MobileCodeEditor keymap is not preempted', () => {
  /*
   * Regression: a Prec.highest keydown handler used to swallow every printable
   * key and Enter, manually inserting a bare character. That preempted the
   * configured keymap so Enter inserted "\n" with no indentation. Removing it
   * lets `insertNewlineAndIndent` run, preserving the leading indentation of the
   * current line on the new line.
   */
  it('auto-indents on Enter (keymap insertNewlineAndIndent runs)', () => {
    const onChange = vi.fn();

    const { container } = render(
      <MobileCodeEditor value={'function f() {\n  const x = 1;'} filePath="src/App.tsx" onChange={onChange} />,
    );

    const content = editorContent(container);

    content.focus();

    /* Move the caret to the end of the indented second line, then press Enter. */
    fireEvent.keyDown(content, { key: 'End' });
    fireEvent.keyDown(content, { key: 'Enter' });

    const value = onChange.mock.lastCall?.[0]?.value as string | undefined;
    expect(value).toBeTruthy();

    /* The new (third) line must carry the 2-space indentation, not be bare. */
    const lines = value!.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toMatch(/^ {2}/);
  });
});

describe('MobileCodeEditor dotenv masking', () => {
  it('does not render dotenv secret values in cleartext', () => {
    /*
     * The caret defaults to the start of the document, so line 1 is revealed
     * for editing; place the secret on a later line to assert masking.
     */
    const { container } = render(
      <MobileCodeEditor value={'PUBLIC_URL=https://app.example\nAPI_KEY=sk-live-supersecret'} filePath=".env" />,
    );

    const content = editorContent(container);

    /* The non-caret secret value must never appear as readable text in the DOM. */
    expect(content.textContent).not.toContain('sk-live-supersecret');

    /* A masked-secret widget should be rendered in its place. */
    expect(container.querySelector('.cm-masked-secret')).toBeTruthy();
  });

  it('renders non-dotenv files in plaintext (no masking)', () => {
    const { container } = render(
      <MobileCodeEditor value={'const apiKey = "sk-live-supersecret";'} filePath="src/config.ts" />,
    );

    const content = editorContent(container);

    expect(content.textContent).toContain('sk-live-supersecret');
    expect(container.querySelector('.cm-masked-secret')).toBeNull();
  });
});

describe('P0 callback ownership during interrupted render', () => {
  afterEach(cleanup);
  it('keeps edits and save bound to the visible document when a later render suspends', async () => {
    const changes: Array<{ path: string; value: string }> = [];
    const saves: string[] = [];

    let switchFile!: () => void;
    let ready = false;
    let release!: () => void;

    const never = new Promise<void>((resolve) => {
      release = resolve;
    });

    function Suspend({ active }: { active: boolean }) {
      if (active && !ready) {
        throw never;
      }

      return null;
    }

    function Fixture() {
      const [path, setPath] = useState('types.ts');
      switchFile = () => startTransition(() => setPath('card.tsx'));

      return (
        <Suspense fallback={<div>loading</div>}>
          <MobileCodeEditor
            filePath={path}
            value={path === 'types.ts' ? 'ORIGINAL TYPES' : 'ORIGINAL CARD'}
            onChange={(u) => changes.push({ path, value: u.value })}
            onSave={() => saves.push(path)}
          />
          <Suspend active={path === 'card.tsx'} />
        </Suspense>
      );
    }

    const mounted = render(<Fixture />);
    await act(async () => switchFile());

    const content = mounted.container.querySelector('.cm-content') as HTMLElement;
    expect(content.textContent).toBe('ORIGINAL TYPES');

    const editor = EditorView.findFromDOM(content)!;
    act(() => editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: 'CANDIDATE TYPES' } }));
    act(() => fireEvent.keyDown(content, { key: 's', code: 'KeyS', ctrlKey: true }));
    expect.soft(changes.at(-1)).toEqual({ path: 'types.ts', value: 'CANDIDATE TYPES' });
    expect(saves).toEqual(['types.ts']);
    await act(async () => {
      ready = true;
      release();
    });
    expect(content.textContent).toBe('ORIGINAL CARD');
    act(() => editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: 'CANDIDATE CARD' } }));
    act(() => fireEvent.keyDown(content, { key: 's', code: 'KeyS', ctrlKey: true }));
    expect(changes.at(-1)).toEqual({ path: 'card.tsx', value: 'CANDIDATE CARD' });
    expect(saves).toEqual(['types.ts', 'card.tsx']);
  });
});

describe('Current file search', () => {
  it('opens without a shortcut, reports matches and restores the selected match', () => {
    const { container, getByRole } = render(<MobileCodeEditor value="cat dog cat cat" filePath="fiction.txt" />);
    const content = editorContent(container);
    const view = EditorView.findFromDOM(content)!;

    fireEvent.click(getByRole('button', { name: 'Find in file' }));

    const input = getByRole('textbox', { name: 'Find' });
    input.focus(); // jsdom does not focus inputs on select().
    fireEvent.change(input, { target: { value: 'zzz' } });
    expect(getByRole('status').textContent).toBe('No matches');
    fireEvent.change(input, { target: { value: 'cat' } });
    fireEvent.click(getByRole('button', { name: 'Next' }));
    expect(getByRole('status').textContent).toBe('1 / 3');
    fireEvent.click(getByRole('button', { name: 'Previous' }));
    expect(getByRole('status').textContent).toBe('3 / 3');
    fireEvent.click(getByRole('button', { name: 'Close' }));
    expect(view.state.selection.main).toMatchObject({ from: 12, to: 15 });
    expect(document.activeElement).toBe(content);
  });
});
