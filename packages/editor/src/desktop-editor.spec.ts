/** @vitest-environment jsdom */
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { createElement, StrictMode, Suspense, lazy } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, expect, it, vi } from 'vitest';
import {
  DesktopCodeEditor,
  EditorAdapter,
  DesktopEditorFocusProvider,
  EditorFocusHandoffBoundary,
  preloadDesktopCodeEditor,
  useDesktopEditorFocusHandoff,
  useDesktopEditorComposing,
} from './index.js';

type TestUri = { path: string; toString: () => string };
type TestModel = {
  isDisposed: () => boolean;
  uri: TestUri;
  getValue: (eol?: number, preserveBOM?: boolean) => string;
  setValue: (value: string) => void;
  dispose: () => void;
  getOffsetAt: (position: { lineNumber: number; column: number }) => number;
  getPositionAt: (offset: number) => { lineNumber: number; column: number };
};
type TestEditor = {
  getModel: () => TestModel;
  getValue: () => string;
  contentChanged: () => void;
  getSelections: () => Array<{
    selectionStartLineNumber: number;
    selectionStartColumn: number;
    positionLineNumber: number;
    positionColumn: number;
  }>;
  setSelections: (
    selections: Array<{
      selectionStartLineNumber: number;
      selectionStartColumn: number;
      positionLineNumber: number;
      positionColumn: number;
    }>,
  ) => void;
  updateOptions: ReturnType<typeof vi.fn>;
  disposed: boolean;
  input: HTMLTextAreaElement;
  startComposition(): void;
  endComposition(): void;
  viewState: { column: number; scrollTop: number };
  focusedViewState?: { column: number; scrollTop: number };
};

const pendingMonaco = vi.hoisted(() => {
  let release!: () => void;

  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { ready, release, created: [] as TestEditor[], setTheme: vi.fn() };
});

const pendingTabFocus = vi.hoisted(() => {
  let release!: () => void;

  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { ready, release };
});

vi.mock('monaco-editor/esm/vs/editor/contrib/toggleTabFocusMode/browser/toggleTabFocusMode.js', async () => {
  await pendingTabFocus.ready;

  return {};
});

vi.mock('monaco-editor/esm/vs/editor/editor.api', async () => {
  await pendingMonaco.ready;

  const models = new Map<string, TestModel>();
  const disposable = () => ({ dispose: vi.fn() });

  const createModel = (initial: string, _language: string, uri: TestUri): TestModel => {
    if (models.has(uri.toString())) {
      throw new Error(`ModelService: Cannot add model because it already exists: ${uri.toString()}`);
    }

    let value = initial;
    let disposed = false;

    const model: TestModel = {
      uri,
      isDisposed: () => disposed,
      getValue: (_, preserveBOM) => (preserveBOM ? value : value.replace(/^\uFEFF/, '')),
      getOffsetAt: ({ lineNumber, column }) =>
        value
          .split('\n')
          .slice(0, lineNumber - 1)
          .reduce((sum, line) => sum + line.length + 1, 0) +
        column -
        1,
      getPositionAt: (offset) => {
        const lines = value.slice(0, offset).split('\n');
        return { lineNumber: lines.length, column: lines[lines.length - 1].length + 1 };
      },
      setValue: (next) => {
        value = next;

        for (const editor of pendingMonaco.created) {
          if (!editor.disposed && editor.getModel() === model) {
            editor.contentChanged();
          }
        }
      },
      dispose: () => {
        disposed = true;
        models.delete(uri.toString());
      },
    };
    models.set(uri.toString(), model);

    return model;
  };

  return {
    Uri: { parse: (uri: string): TestUri => ({ path: uri.replace('file://', ''), toString: () => uri }) },
    KeyMod: { CtrlCmd: 1, Shift: 2 },
    KeyCode: { KeyS: 1, F2: 2, F12: 3, KeyR: 4 },
    editor: {
      createModel,
      getModel: (uri: TestUri) => models.get(uri.toString()),
      defineTheme: vi.fn(),
      setTheme: pendingMonaco.setTheme,
      setModelLanguage: vi.fn(),
      registerCommand: disposable,
      ShowLightbulbIconMode: { On: 'on', Off: 'off' },
      create: (_container: HTMLElement, options: { model: TestModel }) => {
        const input = document.createElement('textarea');
        _container.append(input);

        let model = options.model;
        let onChange: () => void = () => undefined;
        let onDispose: () => void = () => undefined;
        let onCompositionStart = () => undefined as void;
        let onCompositionEnd = () => undefined as void;

        let selections = [
          { selectionStartLineNumber: 1, selectionStartColumn: 1, positionLineNumber: 1, positionColumn: 1 },
        ];

        const editor = {
          getSelections: () => selections,
          setSelections: (next: typeof selections) => {
            selections = next;
          },
          input,
          startComposition: () => onCompositionStart(),
          endComposition: () => onCompositionEnd(),
          onDidCompositionStart: (callback: () => void) => {
            onCompositionStart = callback;
            return disposable();
          },
          onDidCompositionEnd: (callback: () => void) => {
            onCompositionEnd = callback;
            return disposable();
          },
          viewState: { column: 1, scrollTop: 0 },
          focusedViewState: undefined as TestEditor['focusedViewState'],
          saveViewState: () => ({ ...editor.viewState }),
          restoreViewState: (state: TestEditor['viewState']) => {
            editor.viewState = { ...state };
          },
          disposed: false,
          getModel: () => model,
          getValue: () => model.getValue(),
          contentChanged: () => onChange(),
          setModel: (next: TestModel) => {
            model = next;
          },
          onDidChangeModelContent: (callback: () => void) => {
            onChange = callback;
            return disposable();
          },
          onDidChangeCursorSelection: disposable,
          onDidDispose: (callback: () => void) => {
            onDispose = callback;
            return disposable();
          },
          dispose: () => {
            editor.disposed = true;
            input.remove();
            onDispose();
          },
          addCommand: vi.fn(),
          addAction: vi.fn(),
          updateOptions: vi.fn(),
          focus: vi.fn(() => {
            editor.focusedViewState = { ...editor.viewState };
            input.focus();
          }),
          hasTextFocus: () => document.activeElement === input,
        };
        pendingMonaco.created.push(editor);

        return editor;
      },
    },
    languages: {
      registerCompletionItemProvider: disposable,
      registerDefinitionProvider: disposable,
      registerReferenceProvider: disposable,
      registerRenameProvider: disposable,
      registerDocumentSymbolProvider: disposable,
      registerCodeLensProvider: disposable,
    },
  };
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('lang');
  pendingMonaco.created.length = 0;
});

it('initializes the latest document after a delayed import and ignores an unmounted editor', async () => {
  const preload = preloadDesktopCodeEditor();
  expect(preloadDesktopCodeEditor()).toBe(preload);
  expect(pendingMonaco.created).toHaveLength(0);

  const onChange = vi.fn();
  const onSave = vi.fn();
  const props = (filePath: string, value: string) => ({ filePath, value, onChange, onSave });
  const mounted = render(createElement(DesktopCodeEditor, props('/README.md', 'INITIAL README')));
  const removed = render(createElement(DesktopCodeEditor, props('/removed.txt', 'UNMOUNTED')));
  removed.unmount();
  mounted.rerender(createElement(DesktopCodeEditor, props('/a.txt', 'DOCUMENT A')));
  mounted.rerender(createElement(DesktopCodeEditor, props('/b.txt', 'DOCUMENT B')));
  mounted.rerender(
    createElement(DesktopCodeEditor, { ...props('/a.txt', 'LATEST A'), readOnly: true, theme: 'light' }),
  );
  await act(async () => {
    pendingMonaco.release();
    await pendingMonaco.ready;
  });
  expect(pendingMonaco.created).toHaveLength(0);
  await act(async () => {
    pendingTabFocus.release();
    await preload;
  });
  expect(pendingMonaco.created).toHaveLength(1);

  const editor = pendingMonaco.created[0];
  expect(editor.getModel().uri.path).toBe('/a.txt');
  expect(editor.getValue()).toBe('LATEST A');
  expect(editor.updateOptions).toHaveBeenLastCalledWith(expect.objectContaining({ readOnly: true }));
  expect(pendingMonaco.setTheme).toHaveBeenLastCalledWith('vibecore-vs-light');
  expect(onChange).not.toHaveBeenCalled();
  expect(onSave).not.toHaveBeenCalled();
  mounted.rerender(createElement(DesktopCodeEditor, props('/b.txt', 'DOCUMENT B')));
  expect(editor.getModel().uri.path).toBe('/b.txt');
  expect(editor.getValue()).toBe('DOCUMENT B');
  mounted.rerender(createElement(DesktopCodeEditor, props('/a.txt', 'LATEST A')));
  expect(editor.getModel().uri.path).toBe('/a.txt');
  expect(editor.getValue()).toBe('LATEST A');
  mounted.rerender(createElement(DesktopCodeEditor, props('/a.txt', 'EXTERNAL UPDATE')));
  expect(editor.getValue()).toBe('EXTERNAL UPDATE');
  expect(onChange).not.toHaveBeenCalled();
  expect(onSave).not.toHaveBeenCalled();
  act(() => editor.getModel().setValue('USER EDIT'));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ value: 'USER EDIT', source: 'monaco' });
  expect(onSave).not.toHaveBeenCalled();
  onChange.mockClear();
  mounted.rerender(
    createElement(DesktopCodeEditor, { ...props('/a.txt', 'LATEST A'), readOnly: true, theme: 'light' }),
  );
  await act(async () => {
    document.documentElement.lang = 'fr';
    window.dispatchEvent(new Event('vibecore:language-change'));
    await Promise.resolve();
  });
  expect(pendingMonaco.created).toHaveLength(2);

  const remounted = pendingMonaco.created[1];
  expect(remounted.getModel().uri.path).toBe('/a.txt');
  expect(remounted.getValue()).toBe('LATEST A');
  expect(remounted.updateOptions).toHaveBeenLastCalledWith(expect.objectContaining({ readOnly: true }));
  expect(pendingMonaco.setTheme).toHaveBeenLastCalledWith('vibecore-vs-light');
  expect(onChange).not.toHaveBeenCalled();
  expect(onSave).not.toHaveBeenCalled();
});

it('borrows an existing model and never destroys it on unmount', async () => {
  pendingMonaco.release();

  const monaco = await import('monaco-editor/esm/vs/editor/editor.api');
  const uri = monaco.Uri.parse('file:///existing.txt');
  const external = monaco.editor.createModel('EXTERNAL', 'plaintext', uri);
  const mounted = render(createElement(DesktopCodeEditor, { filePath: '/existing.txt', value: 'EXTERNAL' }));
  await waitFor(() => expect(pendingMonaco.created.filter((e) => !e.disposed)).toHaveLength(1));

  const editor = pendingMonaco.created.find((e) => !e.disposed)!;
  expect(editor.getModel()).toBe(external);
  mounted.unmount();
  expect(external.isDisposed()).toBe(false);
  external.dispose();
});

it('shares one file across two editors, locale remount and independent unmount', async () => {
  pendingMonaco.release();

  const onChange = vi.fn();
  const props = { filePath: '/shared.txt', value: 'SHARED DRAFT', onChange };
  const first = render(createElement(DesktopCodeEditor, props));
  await waitFor(() => expect(pendingMonaco.created.filter((e) => !e.disposed)).toHaveLength(1));

  const model = pendingMonaco.created.find((e) => !e.disposed)!.getModel();

  const second = render(createElement(DesktopCodeEditor, props));
  await waitFor(() => expect(pendingMonaco.created.filter((e) => !e.disposed)).toHaveLength(2));
  expect(pendingMonaco.created.filter((e) => !e.disposed).every((e) => e.getModel() === model)).toBe(true);
  first.rerender(createElement(DesktopCodeEditor, { ...props, value: 'EXTERNAL UPDATE' }));
  second.rerender(createElement(DesktopCodeEditor, { ...props, value: 'EXTERNAL UPDATE' }));
  expect(onChange).not.toHaveBeenCalled();
  first.rerender(createElement(DesktopCodeEditor, props));
  second.rerender(createElement(DesktopCodeEditor, props));
  expect(onChange).not.toHaveBeenCalled();
  first.unmount();
  expect(model.isDisposed()).toBe(false);
  expect(pendingMonaco.created.find((e) => !e.disposed)!.getValue()).toBe('SHARED DRAFT');
  await act(async () => {
    document.documentElement.lang = 'fr';
    window.dispatchEvent(new Event('vibecore:language-change'));
    await Promise.resolve();
  });

  await waitFor(() => expect(pendingMonaco.created.filter((editor) => !editor.disposed)).toHaveLength(1));

  const active = pendingMonaco.created.filter((e) => !e.disposed);
  expect(active).toHaveLength(1);
  expect(active[0].getValue()).toBe('SHARED DRAFT');
  expect(active[0].getModel().isDisposed()).toBe(false);
  second.unmount();
  expect(active[0].getModel().isDisposed()).toBe(true);
});

it('keeps borrowed workspace models alive when indexing stops and the owner unmounts', async () => {
  pendingMonaco.release();

  const monaco = await import('monaco-editor/esm/vs/editor/editor.api');
  const external = monaco.editor.createModel('EXTERNAL INDEX', 'plaintext', monaco.Uri.parse('file:///index.ts'));

  const owner = render(
    createElement(DesktopCodeEditor, {
      filePath: '/owner.ts',
      value: 'OWNER',
      projectFiles: { '/index.ts': 'EXTERNAL INDEX', '/other.ts': 'OTHER' },
    }),
  );
  await waitFor(() => expect(pendingMonaco.created.filter((e) => !e.disposed)).toHaveLength(1));

  /* Editor creation precedes the editorVersion effect that indexes workspace models. */
  await waitFor(() => expect(monaco.editor.getModel(monaco.Uri.parse('file:///other.ts'))).toBeTruthy());

  const indexed = monaco.editor.getModel(monaco.Uri.parse('file:///other.ts'))!;
  expect(indexed).toBeTruthy();

  const borrower = render(createElement(DesktopCodeEditor, { filePath: '/other.ts', value: 'OTHER' }));
  await waitFor(() => expect(pendingMonaco.created.filter((e) => !e.disposed)).toHaveLength(2));
  owner.rerender(createElement(DesktopCodeEditor, { filePath: '/owner.ts', value: 'OWNER', projectFiles: {} }));
  expect(external.isDisposed()).toBe(false);
  expect(indexed.isDisposed()).toBe(false);
  owner.unmount();
  expect(indexed.isDisposed()).toBe(false);
  expect(pendingMonaco.created.find((e) => !e.disposed)!.getModel()).toBe(indexed);
  borrower.unmount();
  expect(indexed.isDisposed()).toBe(true);
  expect(external.isDisposed()).toBe(false);
  external.dispose();
});

function focusShell({
  identity = 'pane-a:/focus.txt',
  visible = true,
  filePath = '/focus.txt',
  value = 'FOCUS',
}: {
  identity?: string;
  visible?: boolean;
  filePath?: string;
  value?: string;
}) {
  useDesktopEditorFocusHandoff();
  return visible ? createElement(DesktopCodeEditor, { filePath, value, focusIdentity: identity }) : null;
}

function focusTree(
  shell: string,
  identity = 'pane-a:/focus.txt',
  visible = true,
  scope = 'project-a',
  options: { filePath?: string; value?: string } = {},
) {
  return createElement(DesktopEditorFocusProvider, {
    key: scope,
    children: createElement(focusShell, { key: shell, identity, visible, ...options }),
  });
}

async function newestEditor() {
  await waitFor(() => expect(pendingMonaco.created.filter((editor) => !editor.disposed)).toHaveLength(1));
  return pendingMonaco.created.find((editor) => !editor.disposed)!;
}

it('hands off focused text across a shell replacement without initial autofocus', async () => {
  const mounted = render(focusTree('pending'));
  const initial = await newestEditor();
  expect(document.activeElement).not.toBe(initial.input);
  initial.viewState = { column: 6, scrollTop: 120 };
  initial.input.focus();
  mounted.rerender(focusTree('ready'));

  const replacement = await newestEditor();
  expect(replacement).not.toBe(initial);
  expect(document.activeElement).toBe(replacement.input);
  expect(replacement.viewState).toEqual({ column: 6, scrollTop: 120 });
  expect(replacement.focusedViewState).toEqual({ column: 6, scrollTop: 120 });
});

it('retains the shell handoff across StrictMode layout effect replay', async () => {
  const mounted = render(createElement(StrictMode, { children: focusTree('pending') }));
  (await newestEditor()).input.focus();
  mounted.rerender(createElement(StrictMode, { children: focusTree('ready') }));

  const replacement = await newestEditor();
  expect(document.activeElement).toBe(replacement.input);
});

it.each(['focus', 'pointer', 'keyboard'])(
  'does not steal focus after an external %s during async replacement',
  async (interaction) => {
    const mounted = render(focusTree('pending'));
    const initial = await newestEditor();
    initial.input.focus();

    const outside = document.createElement('button');
    document.body.append(outside);

    try {
      mounted.rerender(focusTree('ready'));

      if (interaction === 'focus') {
        outside.focus();
      }

      if (interaction === 'pointer') {
        outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      }

      if (interaction === 'keyboard') {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      }

      const replacement = await newestEditor();
      expect(document.activeElement).not.toBe(replacement.input);

      if (interaction === 'focus') {
        expect(document.activeElement).toBe(outside);
      }
    } finally {
      outside.remove();
    }
  },
);

it('does not retain focus after closing and reopening an editor in the same shell', async () => {
  const mounted = render(focusTree('ready'));
  (await newestEditor()).input.focus();
  mounted.rerender(focusTree('ready', undefined, false));
  await act(async () => {
    await Promise.resolve();
  });
  mounted.rerender(focusTree('ready'));

  const replacement = await newestEditor();
  expect(document.activeElement).not.toBe(replacement.input);
});

it.each(['pane-b:/focus.txt', 'pane-a:/other.txt'])(
  'does not transfer focus to different identity %s',
  async (identity) => {
    const mounted = render(focusTree('pending'));
    (await newestEditor()).input.focus();
    mounted.rerender(focusTree('ready', identity));

    const replacement = await newestEditor();
    expect(document.activeElement).not.toBe(replacement.input);
  },
);

it('does not carry focus across a provider scope change', async () => {
  const mounted = render(focusTree('pending'));
  (await newestEditor()).input.focus();
  mounted.rerender(focusTree('ready', undefined, true, 'project-b'));

  const replacement = await newestEditor();
  expect(document.activeElement).not.toBe(replacement.input);
});

it('does not restore a shell intent after a commit without a matching replacement', async () => {
  const mounted = render(focusTree('pending'));
  (await newestEditor()).input.focus();
  mounted.rerender(focusTree('intermediate', undefined, false));
  await act(async () => {
    await Promise.resolve();
  });
  mounted.rerender(focusTree('later'));

  const replacement = await newestEditor();
  expect(document.activeElement).not.toBe(replacement.input);
});

it.each([
  ['contents', { value: 'CHANGED' }],
  ['URI', { filePath: '/different.txt' }],
] as const)('does not restore stale caret or focus after model %s diverges', async (_kind, options) => {
  const mounted = render(focusTree('pending'));
  const initial = await newestEditor();
  initial.viewState = { column: 6, scrollTop: 120 };
  initial.input.focus();
  mounted.rerender(focusTree('ready', undefined, true, undefined, options));

  const replacement = await newestEditor();
  expect(document.activeElement).not.toBe(replacement.input);
  expect(replacement.viewState).toEqual({ column: 1, scrollTop: 0 });
});

it('does not restore focus when a borrowed model still has old content but incoming props changed', async () => {
  const monaco = await import('monaco-editor/esm/vs/editor/editor.api');
  const model = monaco.editor.createModel('FOCUS', 'plaintext', monaco.Uri.parse('file:///focus.txt'));
  const mounted = render(focusTree('pending'));
  (await newestEditor()).input.focus();
  mounted.rerender(focusTree('ready', undefined, true, undefined, { value: 'CHANGED' }));

  const replacement = await newestEditor();
  expect(replacement.getValue()).toBe('CHANGED');
  expect(document.activeElement).not.toBe(replacement.input);
  mounted.unmount();
  model.dispose();
});

function compositionStatus() {
  return createElement('output', { 'data-testid': 'composition-status' }, String(useDesktopEditorComposing()));
}

function compositionTree(visible = true, scope = 'project-a') {
  return createElement(DesktopEditorFocusProvider, {
    key: scope,
    children: [
      visible ? createElement(DesktopCodeEditor, { key: 'editor', filePath: '/composition.txt', value: 'IME' }) : null,
      createElement(compositionStatus, { key: 'status' }),
    ],
  });
}

it('reports only native composition activity, not focus or ordinary typing', async () => {
  const mounted = render(compositionTree());
  const editor = await newestEditor();
  editor.input.focus();
  act(() => editor.getModel().setValue('ordinary typing'));
  expect(mounted.getByTestId('composition-status').textContent).toBe('false');
  act(() => editor.startComposition());
  expect(mounted.getByTestId('composition-status').textContent).toBe('true');
  act(() => {
    editor.getModel().setValue('日本');
    editor.endComposition();
  });
  expect(mounted.getByTestId('composition-status').textContent).toBe('false');
  expect(editor.getValue()).toBe('日本');
});

it('clears composition when its editor is disposed and never carries it into another scope', async () => {
  const mounted = render(compositionTree());
  act(() => pendingMonaco.created.find((editor) => !editor.disposed)?.startComposition());

  const initial = await newestEditor();
  act(() => initial.startComposition());
  expect(mounted.getByTestId('composition-status').textContent).toBe('true');
  mounted.rerender(compositionTree(false));
  expect(mounted.getByTestId('composition-status').textContent).toBe('false');
  mounted.rerender(compositionTree());

  const next = await newestEditor();
  act(() => next.startComposition());
  mounted.rerender(compositionTree(true, 'project-b'));
  await newestEditor();
  expect(mounted.getByTestId('composition-status').textContent).toBe('false');
});

it('keeps simultaneous compositions independent within the same provider', async () => {
  const mounted = render(
    createElement(DesktopEditorFocusProvider, {
      children: [
        createElement(DesktopCodeEditor, { key: 'a', filePath: '/composition-a.txt', value: 'A' }),
        createElement(DesktopCodeEditor, { key: 'b', filePath: '/composition-b.txt', value: 'B' }),
        createElement(compositionStatus, { key: 'status' }),
      ],
    }),
  );
  await waitFor(() => expect(pendingMonaco.created.filter((editor) => !editor.disposed)).toHaveLength(2));

  const [first, second] = pendingMonaco.created.filter((editor) => !editor.disposed);
  act(() => {
    first.startComposition();
    second.startComposition();
  });
  expect(mounted.getByTestId('composition-status').textContent).toBe('true');
  act(() => first.endComposition());
  expect(mounted.getByTestId('composition-status').textContent).toBe('true');
  act(() => second.endComposition());
  expect(mounted.getByTestId('composition-status').textContent).toBe('false');
});

function resizeEditor(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  Object.defineProperty(HTMLElement.prototype, 'getClientRects', { configurable: true, value: () => [] });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  window.dispatchEvent(new Event('orientationchange'));
}

function portableTree(
  scope = 'project-a',
  identity = 'pane-main:/portable.txt',
  value = 'A😀B\nSecond line',
  filePath = '/portable.txt',
) {
  return createElement(DesktopEditorFocusProvider, {
    key: scope,
    children: createElement(EditorAdapter, { value, filePath, focusIdentity: identity }),
  });
}

function mobileView(container: HTMLElement) {
  return EditorView.findFromDOM(container.querySelector('.cm-content')!)!;
}

it.each([false, true])(
  'keeps portable UTF16 selection and focus through CodeMirror to Monaco and back (StrictMode %s)',
  async (strict) => {
    resizeEditor(390);

    const mounted = render(strict ? createElement(StrictMode, { children: portableTree() }) : portableTree());
    const mobile = mobileView(mounted.container);
    mobile.dispatch({ selection: EditorSelection.single(8, 3) });
    mobile.focus();
    await act(async () => {
      resizeEditor(1280);
    });

    const desktop = await newestEditor();
    expect(document.activeElement).toBe(desktop.input);
    expect(desktop.getSelections()).toEqual([
      { selectionStartLineNumber: 2, selectionStartColumn: 4, positionLineNumber: 1, positionColumn: 4 },
    ]);
    await act(async () => {
      resizeEditor(390);
    });

    const restored = mobileView(mounted.container);
    expect(restored.hasFocus).toBe(true);
    expect([restored.state.selection.main.anchor, restored.state.selection.main.head]).toEqual([8, 3]);
  },
);

it('does not refocus a resized editor after the user focuses an outside control', async () => {
  resizeEditor(390);

  const mounted = render(portableTree());
  mobileView(mounted.container).focus();

  const outside = document.createElement('button');
  document.body.append(outside);

  try {
    outside.focus();
    await act(async () => {
      resizeEditor(1280);
    });

    const desktop = await newestEditor();
    expect(document.activeElement).toBe(outside);
    expect(desktop.getSelections()[0].positionColumn).toBe(1);
  } finally {
    outside.remove();
  }
});

it.each(['scope', 'identity', 'contents', 'filePath'])(
  'rejects cross-engine focus when %s changed',
  async (changed) => {
    resizeEditor(390);

    const mounted = render(portableTree());
    const mobile = mobileView(mounted.container);
    mobile.dispatch({ selection: EditorSelection.single(8, 3) });
    mobile.focus();
    await act(async () => {
      resizeEditor(1280);
      mounted.rerender(
        portableTree(
          changed === 'scope' ? 'project-b' : 'project-a',
          changed === 'identity' ? 'pane-other:/portable.txt' : 'pane-main:/portable.txt',
          changed === 'contents' ? 'DIFFERENT' : 'A😀B\nSecond line',
          changed === 'filePath' ? '/other.txt' : '/portable.txt',
        ),
      );
    });

    const desktop = await newestEditor();
    expect(document.activeElement).not.toBe(desktop.input);
    expect(desktop.getSelections()[0].positionColumn).toBe(1);
  },
);

it.each(['pointer', 'keyboard', 'focus'])(
  'cancels an async cross-engine handoff after outside %s',
  async (interaction) => {
    resizeEditor(390);

    const mounted = render(portableTree());
    mobileView(mounted.container).focus();

    const outside = document.createElement('button');
    document.body.append(outside);

    try {
      act(() => {
        resizeEditor(1280);
      });

      if (interaction === 'pointer') {
        outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      }

      if (interaction === 'keyboard') {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      }

      if (interaction === 'focus') {
        outside.focus();
      }

      const desktop = await newestEditor();
      expect(document.activeElement).not.toBe(desktop.input);
    } finally {
      outside.remove();
    }
  },
);

it('does not transfer unfinished native composition to another engine', async () => {
  resizeEditor(390);

  const mounted = render(portableTree());
  const mobile = mobileView(mounted.container);
  mobile.focus();
  mobile.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  await act(async () => {
    resizeEditor(1280);
  });

  const desktop = await newestEditor();
  expect(document.activeElement).not.toBe(desktop.input);
});

it('does not refocus a later editor after closing the route', async () => {
  resizeEditor(390);

  const mounted = render(portableTree());
  mobileView(mounted.container).focus();
  mounted.unmount();
  await Promise.resolve();
  resizeEditor(1280);
  render(portableTree());

  const desktop = await newestEditor();
  expect(document.activeElement).not.toBe(desktop.input);
});

it('preserves multiple portable ranges and the primary range across engines', async () => {
  resizeEditor(390);

  const mounted = render(portableTree());
  const mobile = mobileView(mounted.container);
  mobile.dispatch({ selection: EditorSelection.create([EditorSelection.range(0, 1), EditorSelection.range(9, 6)], 1) });
  mobile.focus();
  await act(async () => {
    resizeEditor(1280);
  });

  const desktop = await newestEditor();
  expect(desktop.getSelections()).toEqual([
    { selectionStartLineNumber: 2, selectionStartColumn: 5, positionLineNumber: 2, positionColumn: 2 },
    { selectionStartLineNumber: 1, selectionStartColumn: 1, positionLineNumber: 1, positionColumn: 2 },
  ]);
  await act(async () => {
    resizeEditor(390);
  });

  const restored = mobileView(mounted.container);
  expect(restored.state.selection.mainIndex).toBe(1);
  expect(restored.state.selection.ranges.map(({ anchor, head }) => [anchor, head])).toEqual([
    [0, 1],
    [9, 6],
  ]);
  expect(restored.hasFocus).toBe(true);
});

it('does not transfer unfinished Monaco composition into CodeMirror', async () => {
  resizeEditor(1280);

  const mounted = render(portableTree());
  const desktop = await newestEditor();
  desktop.input.focus();
  desktop.startComposition();
  await act(async () => {
    resizeEditor(390);
  });
  expect(mobileView(mounted.container).hasFocus).toBe(false);
});

it('does not steal outside focus when switching Monaco into CodeMirror', async () => {
  resizeEditor(1280);

  const mounted = render(portableTree());
  (await newestEditor()).input.focus();

  const outside = document.createElement('button');
  document.body.append(outside);

  try {
    outside.focus();
    await act(async () => {
      resizeEditor(390);
    });
    expect(document.activeElement).toBe(outside);
    expect(mobileView(mounted.container).hasFocus).toBe(false);
  } finally {
    outside.remove();
  }
});

// Characterization: portable offsets currently require identical engine serialization.
it('declines CRLF-to-LF handoff instead of applying physical CRLF offsets to CodeMirror', async () => {
  resizeEditor(1280);

  const source = 'A😀B\r\nSecond line';
  const mounted = render(portableTree('project-a', 'pane-main:/portable.txt', source));
  const desktop = await newestEditor();
  desktop.setSelections([
    { selectionStartLineNumber: 2, selectionStartColumn: 4, positionLineNumber: 1, positionColumn: 4 },
  ]);
  desktop.input.focus();
  expect(desktop.getModel().getOffsetAt({ lineNumber: 2, column: 4 })).toBe(9);
  await act(async () => {
    resizeEditor(390);
  });

  const mobile = mobileView(mounted.container);
  expect(mobile.state.doc.toString()).toBe('A😀B\nSecond line');
  expect(mobile.state.doc.line(2).from + 3).toBe(8);
  expect(mobile.hasFocus).toBe(false);
  expect([mobile.state.selection.main.anchor, mobile.state.selection.main.head]).toEqual([0, 0]);
});

it.each(['resolved', 'focus', 'pointer', 'navigation', 'scope', 'cancel', 'composition', 'strict'])(
  'owns a deferred editor destination until %s',
  async (scenario) => {
    resizeEditor(1280);

    let release!: (module: { default: typeof EditorAdapter }) => void;

    const deferredEditor = lazy(
      () =>
        new Promise<{ default: typeof EditorAdapter }>((resolve) => {
          release = resolve;
        }),
    );

    const identity = 'pane-main:/portable.txt';
    const props = { value: 'A😀B\nSecond line', filePath: '/portable.txt', focusIdentity: identity };

    const makeTree = (phase: 'source' | 'pending' | 'off', scope = 'project-a') => {
      const children =
        phase === 'source'
          ? createElement(EditorAdapter, props)
          : createElement(EditorFocusHandoffBoundary, {
              identity: phase === 'pending' ? identity : undefined,
              children: createElement(Suspense, {
                fallback: createElement('span', null, 'Loading destination'),
                children: createElement(deferredEditor, props),
              }),
            });

      const tree = createElement(DesktopEditorFocusProvider, { key: scope, children });

      return scenario === 'strict' ? createElement(StrictMode, { children: tree }) : tree;
    };

    const mounted = render(makeTree('source'));
    const desktop = await newestEditor();
    desktop.setSelections([
      { selectionStartLineNumber: 2, selectionStartColumn: 4, positionLineNumber: 1, positionColumn: 4 },
    ]);
    desktop.input.focus();

    if (scenario === 'composition') {
      desktop.startComposition();
    }

    await act(async () => {
      resizeEditor(390);
      mounted.rerender(makeTree('pending'));
    });
    expect(mounted.getByText('Loading destination')).toBeTruthy();
    expect(mounted.container.querySelector('.cm-content')).toBeNull();

    const outside = document.createElement('button');
    document.body.append(outside);

    try {
      if (scenario === 'focus') {
        outside.focus();
      }

      if (scenario === 'pointer') {
        outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      }

      if (scenario === 'navigation') {
        mounted.rerender(makeTree('off'));
        mounted.rerender(makeTree('pending'));
      }

      if (scenario === 'scope') {
        mounted.rerender(makeTree('pending', 'other-project'));
      }

      if (scenario === 'cancel') {
        mounted.unmount();
      }

      await act(async () => {
        release({ default: EditorAdapter });
      });

      if (scenario === 'cancel') {
        expect(document.querySelector('.cm-content')).toBeNull();
        return;
      }

      const mobile = mobileView(mounted.container);
      const allowed = scenario === 'resolved' || scenario === 'strict';
      expect(mobile.hasFocus).toBe(allowed);
      expect([mobile.state.selection.main.anchor, mobile.state.selection.main.head]).toEqual(allowed ? [8, 3] : [0, 0]);

      if (scenario === 'focus') {
        expect(document.activeElement).toBe(outside);
      }
    } finally {
      outside.remove();
    }
  },
);

it('hands off a focused editor created before its registration render commits to a deferred destination', async () => {
  resizeEditor(1280);
  pendingMonaco.release();
  pendingTabFocus.release();

  let created!: (editor: TestEditor) => void;

  const appeared = new Promise<TestEditor>((resolve) => {
    created = resolve;
  });

  const originalPush = pendingMonaco.created.push.bind(pendingMonaco.created);

  const pushed = vi.spyOn(pendingMonaco.created, 'push').mockImplementation((...editors) => {
    const length = originalPush(...editors);
    created(editors[0]);

    return length;
  });

  let release!: (module: { default: typeof EditorAdapter }) => void;

  const deferredEditor = lazy(
    () =>
      new Promise<{ default: typeof EditorAdapter }>((resolve) => {
        release = resolve;
      }),
  );

  const identity = 'pane-main:/portable.txt';
  const props = { value: 'A😀B\nSecond line', filePath: '/portable.txt', focusIdentity: identity };

  const tree = (pending: boolean) =>
    createElement(DesktopEditorFocusProvider, {
      children: pending
        ? createElement(EditorFocusHandoffBoundary, {
            identity,
            children: createElement(Suspense, {
              fallback: createElement('span', null, 'Loading destination'),
              children: createElement(deferredEditor, props),
            }),
          })
        : createElement(EditorAdapter, props),
    });

  const mounted = render(tree(false));

  try {
    // Observe creation directly, without waiting for React to commit the later editorVersion render.
    const desktop = await appeared;
    pushed.mockRestore();
    desktop.setSelections([
      { selectionStartLineNumber: 2, selectionStartColumn: 4, positionLineNumber: 1, positionColumn: 4 },
    ]);
    desktop.input.focus();
    expect(document.activeElement).toBe(desktop.input);
    flushSync(() => {
      resizeEditor(390);
      mounted.rerender(tree(true));
    });
    expect(mounted.getByText('Loading destination')).toBeTruthy();
    await act(async () => {
      release({ default: EditorAdapter });
    });

    const mobile = mobileView(mounted.container);
    expect(mobile.hasFocus).toBe(true);
    expect([mobile.state.selection.main.anchor, mobile.state.selection.main.head]).toEqual([8, 3]);
  } finally {
    pushed.mockRestore();
  }
});

it('keeps the UTF-8 BOM on edits and avoids resetting undo history on controlled echoes', async () => {
  pendingMonaco.release();
  pendingTabFocus.release();

  const onChange = vi.fn();
  const props = { filePath: '/bom.txt', value: '\uFEFFété\r\n', onChange };
  const mounted = render(createElement(DesktopCodeEditor, props));
  await waitFor(() => expect(pendingMonaco.created).toHaveLength(1));

  const model = pendingMonaco.created[0].getModel();
  const edited = '\uFEFFété!\r\n';
  act(() => model.setValue(edited));
  expect(onChange).toHaveBeenCalledWith({ value: edited, source: 'monaco' });

  const reset = vi.spyOn(model, 'setValue');
  mounted.rerender(createElement(DesktopCodeEditor, { ...props, value: edited }));
  expect(reset).not.toHaveBeenCalled();
});
