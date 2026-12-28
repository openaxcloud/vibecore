/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import { focusSelectedTab } from './selector-focus';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function setup() {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));

  const root = document.createElement('div');
  const tab = document.createElement('button');
  const opener = document.createElement('button');
  root.append(tab, opener);
  document.body.append(root);

  return { root, tab, opener, paint: () => frames.forEach((frame) => frame(0)) };
}

it.each(['preview', 'agent'] as const)('focuses the selected mobile %s tab after the switcher closes', (id) => {
  const { root, tab, opener, paint } = setup();
  opener.focus();
  focusSelectedTab(root, id);
  opener.remove();
  tab.dataset.testid = `tab-${id}`;
  tab.setAttribute('aria-current', 'page');
  paint();
  expect(document.activeElement).toBe(tab);
});

it('focuses the active desktop Preview in the originating pane only', () => {
  const { root, tab, paint } = setup();
  tab.setAttribute('role', 'tab');
  tab.dataset.panel = 'preview';
  tab.setAttribute('aria-selected', 'true');
  document.body.prepend(tab.cloneNode());
  focusSelectedTab(root, 'desktop-preview');
  paint();
  expect(document.activeElement).toBe(tab);
});

it('leaves an intervening focus change and a superseded selection alone', () => {
  const { root, tab, opener, paint } = setup();
  tab.dataset.testid = 'tab-preview';
  tab.setAttribute('aria-current', 'page');
  focusSelectedTab(root, 'preview');
  opener.focus();
  paint();
  expect(document.activeElement).toBe(opener);
  opener.remove();
  tab.removeAttribute('aria-current');
  focusSelectedTab(root, 'preview');
  paint();
  expect(document.activeElement).toBe(document.body);
});
