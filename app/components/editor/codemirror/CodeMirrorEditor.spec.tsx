// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { act, render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { CodeMirrorEditor } from './CodeMirrorEditor';
import { resetEditorSettings, setEditorSettings } from '~/lib/stores/editor-settings';

it('keeps the current editor preferences when restoring a cached file', () => {
  const file = (filePath: string) => (
    <CodeMirrorEditor theme="dark" doc={{ filePath, value: filePath, isBinary: false }} />
  );

  const { container, rerender, unmount } = render(file('a.txt'));

  try {
    rerender(file('b.txt'));
    act(() => {
      setEditorSettings({ fontSize: 18, tabSize: 8, wordWrap: true });
    });
    rerender(file('a.txt'));

    const view = EditorView.findFromDOM(container.querySelector('.cm-content')!)!;

    expect(view.state.doc.toString()).toBe('a.txt');
    expect(view.state.tabSize).toBe(8);
    expect(view.contentDOM.classList.contains('cm-lineWrapping')).toBe(true);
    expect(getComputedStyle(view.dom).getPropertyValue('--vc-editor-font-size')).toBe('18px');
  } finally {
    unmount();
    resetEditorSettings();
  }
});
