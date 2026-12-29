/** @vitest-environment jsdom */
import { cleanup, render } from '@testing-library/react';
import React from 'react';
import { afterEach, expect, it } from 'vitest';
import FilePreview from './FilePreview';

afterEach(cleanup);

it('removes previews one by one even with duplicate names and sizes', () => {
  const files = ['first.png', 'same.png', 'same.png', 'last.png'].map(
    (name, index) => new File([String(index)], name, { type: 'image/png' }),
  );
  const previews = (remaining: File[]) => (
    <FilePreview files={remaining} imageDataList={remaining.map((file) => file.name)} onRemove={() => undefined} />
  );

  const { container, rerender } = render(previews(files));

  rerender(previews(files.slice(1)));
  rerender(previews(files.slice(2)));
  rerender(previews(files.slice(3)));
  expect(Array.from(container.querySelectorAll('img'), (image) => image.alt)).toEqual(['last.png']);
});
