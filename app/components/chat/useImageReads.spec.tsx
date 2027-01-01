/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { toast } from 'react-toastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useImageReads } from './useImageReads';

vi.mock('react-toastify', () => ({ toast: { error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function image(name: string) {
  return new File([name], name, { type: 'image/png' });
}

function setup(language: string) {
  return renderHook((scope: string) => useImageReads(scope, language), { initialProps: 'M1' });
}

describe.each(['fr', 'en'])('image reads (%s)', (language) => {
  it('reserves the last slot before decoding and rejects excess drops and selections', async () => {
    const { result } = setup(language);
    const gate = Promise.withResolvers<File>();

    let selection!: Promise<boolean>;

    await act(async () => {
      const { add, blocksSend } = result.current;
      selection = add(image('slow.png'), 'error', () => gate.promise);
      expect(blocksSend()).toBe(true);
      await Promise.all(['a', 'b', 'c', 'd', 'e'].map((name) => add(image(name), 'error')));
    });

    expect(result.current.busy).toBe(true);
    expect(result.current.files).toHaveLength(3);
    expect(toast.error).toHaveBeenCalledTimes(2);
    await act(async () => {
      gate.resolve(image('slow.png'));
      await selection;
    });
    expect(result.current.blocksSend()).toBe(false);
    expect(result.current.files).toHaveLength(4);
    expect(result.current.images).toEqual(result.current.files.map((f) => 'data:image/png;base64,' + btoa(f.name)));
    await act(() => result.current.add(image('extra'), 'error'));
    expect(toast.error).toHaveBeenCalledTimes(3);
  });

  it.each(['cancel', 'switch'])('never appends an obsolete decode after %s', async (action) => {
    const { result, rerender } = setup(language);
    const gate = Promise.withResolvers<File>();

    let selection!: Promise<boolean>;

    act(() => {
      selection = result.current.add(image('slow.png'), 'error', () => gate.promise);
    });

    if (action === 'cancel') {
      act(result.current.cancel);
    } else {
      rerender('M2');
    }

    expect(result.current.blocksSend()).toBe(false);
    await act(async () => {
      await result.current.add(image('new.png'), 'error');
      gate.resolve(image('slow.png'));
      await selection;
    });
    expect(result.current.files.map((f) => f.name)).toEqual(['new.png']);
    expect(result.current.images).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe.each(['fr', 'en'])('image draft (%s)', (language) => {
  it.each(['same-project reset', 'route switch'])('discards both ready and late entries on %s', async (action) => {
    const { result, rerender } = setup(language);
    const gate = Promise.withResolvers<File>();

    let pending!: Promise<boolean>;

    await act(async () => {
      await result.current.add(image('A'), 'failure');
    });

    const old = result.current;
    const first = old.snapshot();

    act(() => {
      pending = old.add(image('B'), 'failure', () => gate.promise);
    });
    expect(result.current.snapshot()).toBeUndefined();

    if (action === 'route switch') {
      rerender('next');
    } else {
      act(result.current.discard);
    }

    expect(first?.consume()).toBe(false);
    expect(result.current.files).toEqual([]);
    await act(async () => {
      await result.current.add(image('C'), 'failure');
      gate.resolve(image('B'));
      expect(await pending).toBe(false);
      expect(await old.add(image('stale chooser'), 'failure')).toBe(false);
    });
    expect(result.current.snapshot()?.options?.experimental_attachments.map((file) => file.name)).toEqual(['C']);
  });

  it('removing A in the batch where B finishes retains B and its bytes, with no second read', async () => {
    const { result } = setup(language);
    const reader = vi.spyOn(FileReader.prototype, 'readAsDataURL');

    try {
      await act(async () => {
        await result.current.add(image('A'), 'failure');
      });

      const remove = result.current.remove;

      await act(async () => {
        await result.current.add(image('B'), 'failure');
        remove(0);
      });
      reader.mockImplementation(() => {
        throw new Error('no second read allowed');
      });

      const selection = result.current.snapshot();
      const url = 'data:image/png;base64,' + btoa('B');

      expect(result.current.files.map((file) => file.name)).toEqual(['B']);
      expect(selection?.images).toEqual([url]);
      expect(selection?.options?.experimental_attachments).toEqual([{ name: 'B', contentType: 'image/png', url }]);
      expect(reader).toHaveBeenCalledTimes(2);
    } finally {
      reader.mockRestore();
    }
  });

  it('reports malformed data through the localized read failure', async () => {
    const { result } = setup(language);
    const failure = language === 'fr' ? 'Lecture impossible' : 'Read failed';

    const reader = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
      this.onload?.(new ProgressEvent('load') as ProgressEvent<FileReader>);
    });

    try {
      await act(async () => {
        expect(await result.current.add(image('broken.png'), failure)).toBe(false);
      });
      expect(toast.error).toHaveBeenCalledWith(failure);
      expect(result.current.files).toEqual([]);
      expect(result.current.busy).toBe(false);
    } finally {
      reader.mockRestore();
    }
  });

  it('a failed read releases its slot without changing ready entries', async () => {
    const { result } = setup(language);

    await act(async () => {
      await result.current.add(image('A'), 'failure');
    });

    const reader = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(() => {
      throw new Error('read failed');
    });

    try {
      await act(async () => {
        expect(await result.current.add(image('B'), 'failure')).toBe(false);
      });
      expect(result.current.busy).toBe(false);
      expect(result.current.files.map((file) => file.name)).toEqual(['A']);
      expect(toast.error).toHaveBeenCalledWith('failure');
    } finally {
      reader.mockRestore();
    }
  });

  it('consumes only the first turn selection and keeps a later addition', async () => {
    const { result } = setup(language);

    await act(async () => {
      await result.current.add(image('A'), 'failure');
    });

    const first = result.current.snapshot();

    await act(async () => {
      await result.current.add(image('B'), 'failure');
      expect(first?.consume()).toBe(true);
    });
    expect(first?.consume()).toBe(false);
    expect(result.current.snapshot()?.options?.experimental_attachments.map((file) => file.name)).toEqual(['B']);
  });
});
