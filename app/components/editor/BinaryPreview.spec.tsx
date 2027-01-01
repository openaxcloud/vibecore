/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BinaryPreview } from './BinaryPreview';
import { preparePng } from './png-preview';
import { createI18nInstance } from '~/lib/i18n/runtime';

// Synthetic two-pixel RGB scanline (44,55,66) (34,171,93).
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGPQMXdSWh0LAAVDAdAEvUNsAAAAAElFTkSuQmCC';

function dimensions(width: number, height: number) {
  const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
  const header = new DataView(bytes.buffer);
  header.setUint32(16, width);
  header.setUint32(20, height);

  return btoa(String.fromCharCode(...bytes));
}

function preview(filePath: string, value: string, lang: 'en' | 'fr' = 'en') {
  return (
    <I18nextProvider i18n={createI18nInstance(lang)}>
      <BinaryPreview filePath={filePath} value={value} restoreFocus />
    </I18nextProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('local static PNG preview', () => {
  it('accepts only complete static PNG containers with a PNG extension', () => {
    expect(preparePng('a.PNG', png)).toBeInstanceOf(Blob);
    expect(preparePng('a.bin', png)).toBe('unsupported');
    expect(preparePng('a.png', btoa(atob(png).replace('IDAT', 'acTL')))).toBe('unsupported');

    for (const invalid of [
      'https://example.invalid/a.png',
      btoa('<svg/>'),
      png.slice(0, -8),
      btoa(atob(png).replace('IDATx', 'IDAT!')),
      dimensions(0, 1),
      btoa(atob(png) + 'tail'),
    ]) {
      expect(preparePng('a.png', invalid)).toBe('invalid');
    }
  });

  it('limits encoded length before decoding and checks each dimension and total pixels', () => {
    for (const value of [dimensions(4097, 1), dimensions(1, 4097), dimensions(4000, 2001)]) {
      expect(preparePng('a.png', value)).toBe('limit');
    }

    const decode = vi.fn();
    vi.stubGlobal('atob', decode);
    expect(preparePng('a.png', 'A'.repeat(6_000_000))).toBe('limit');
    expect(decode).not.toHaveBeenCalled();
  });

  it('announces loading, success, unsupported and errors, revoking on change and unmount', async () => {
    const createObjectURL = vi.fn().mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:second');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    const view = render(preview('one.png', png));
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'one.png' }));
    expect(screen.getByRole('status').textContent).toMatch(/Loading PNG/);

    const image = screen.getByRole('img', { hidden: true });
    Object.assign(image, { decode: vi.fn().mockResolvedValue(undefined) });
    fireEvent.load(image);
    expect(await screen.findByRole('img', { name: 'one.png' })).toBe(image);
    expect(screen.getByRole('status').textContent).toMatch(/ready/);
    view.rerender(preview('one.png', png.slice(0, -8), 'fr'));
    expect(screen.getByRole('status').textContent).toMatch(/Impossible/);
    expect(screen.queryByRole('img', { hidden: true })).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:first');
    view.rerender(preview('raw.bin', 'AAAA', 'fr'));
    expect(screen.getByRole('status').textContent).toMatch(/PNG fixes/);
    view.rerender(preview('two.png', png, 'fr'));
    fireEvent.error(screen.getByRole('img', { hidden: true }));
    expect(screen.getByRole('status').textContent).toMatch(/Impossible/);
    view.unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:second');
    expect(createObjectURL).toHaveBeenCalledTimes(2);
  });

  it('ignores a late decode after selection changes and reports a rejected decode', async () => {
    let finish!: () => void;

    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });

    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:local'), revokeObjectURL: vi.fn() });

    const view = render(preview('slow.png', png));
    const first = screen.getByRole('img', { hidden: true });
    Object.assign(first, { decode: () => pending });
    fireEvent.load(first);
    view.rerender(preview('unknown.bin', 'AAAA'));
    await act(async () => {
      finish();
      await pending;
    });
    expect(screen.getByRole('status').textContent).toMatch(/Only static/);
    expect(screen.queryByRole('img', { hidden: true })).toBeNull();
    view.rerender(preview('bad.png', png));

    const second = screen.getByRole('img', { hidden: true });
    Object.assign(second, { decode: vi.fn().mockRejectedValue(new Error('decode')) });
    fireEvent.load(second);
    expect(await screen.findByText('Unable to read this PNG image.')).toBeTruthy();
  });

  it('leaves existing keyboard focus in place', () => {
    render(<button type="button">File</button>);

    const button = screen.getByRole('button');
    button.focus();
    render(preview('large.png', dimensions(4097, 1)));
    expect(document.activeElement).toBe(button);
    expect(screen.getByRole('status').textContent).toMatch(/4 MiB/);
  });
});
