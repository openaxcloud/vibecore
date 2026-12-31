/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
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
  return renderHook(
    (scope: string) => {
      const [files, setFiles] = useState<File[]>([]);
      const [images, setImages] = useState<string[]>([]);
      const reads = useImageReads(scope, files.length, language, setFiles, setImages);

      return { ...reads, files, images };
    },
    { initialProps: 'M1' },
  );
}

describe.each(['fr', 'en'])('image reads (%s)', (language) => {
  it('reserves the last slot before decoding and rejects excess drops and selections', async () => {
    const { result } = setup(language);
    const gate = Promise.withResolvers<File>();

    let selection!: Promise<void>;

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

    let selection!: Promise<void>;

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
