/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useRef } from 'react';
import { expect, it, vi } from 'vitest';
import { groupToolRows, toolGroups, useToolGroup } from './ide-tool-groups';
import { chatEn, chatFr } from '~/lib/i18n/catalogs/chat';
import { IDE_ADDRESSABLE_PANELS } from '~/lib/ide/panel-registry';
import { ECODE_MOBILE_TOOLS } from '~/lib/mobile-ide-tabs';
vi.mock('~/utils/constants', () => ({ WORK_DIR: '/home/project' }));

const tools = ECODE_MOBILE_TOOLS.map((item) => ({ ...item, title: item.id, description: '' }));
const ids = (group = '', query = '') => groupToolRows(tools, [], query, group, (k) => k).map((item) => item.id);
it('exposes four shortcuts and seven categories, covering every panel exactly once and both secondary actions', () => {
  expect(ids().slice(0, 4)).toEqual(['agent', 'preview', 'files', 'run']);
  expect(ids()).toHaveLength(11);

  const leaves = Object.keys(toolGroups).flatMap((key) => ids(key).slice(1));
  expect([...ids().slice(0, 3), ...leaves].sort()).toEqual([...IDE_ADDRESSABLE_PANELS, 'commands', 'share'].sort());
});
it('resolves every group label in both languages and keeps the short Code search', () => {
  for (const catalog of [chatEn, chatFr]) {
    const rows = (query: string) =>
      groupToolRows(tools, [], query, '', (key) => catalog[key as keyof typeof chatEn] ?? key);

    for (const id of Object.keys(toolGroups)) {
      const title = rows('').find((item) => item.id === 'group-' + id)?.title;
      expect(title).toBe(catalog[('chat.groups.' + id) as keyof typeof chatEn]);
      expect(title).toBeTruthy();
      expect(title).not.toMatch(/^chat\./);
    }

    for (const query of ['Code', catalog['chat.groups.code']]) {
      expect(rows(query).map((item) => item.id)).toEqual(expect.arrayContaining(toolGroups.code));
    }
  }
});

it('search ignores the open category and keeps a single owner for console and shell', () => {
  for (const alias of ['console', 'output', 'sortie']) {
    expect(ids('code', alias)).toEqual(['logs']);
  }
  expect(ids('project', 'shell')).toEqual(['terminal']);
  expect(ids('project', 'domains')).toEqual(['domains']);
  expect(ids('project', 'publish')).toEqual(['deployments']);
  expect(ids('project', 'checkpoints')).toEqual(['snapshots']);
});

function Menu({ open }: { open: boolean }) {
  const dialog = useRef<HTMLDivElement>(null);
  const { group, navigate } = useToolGroup(open, dialog);

  return open ? (
    <div ref={dialog}>
      {ids(group).map((id) => (
        <button type="button" key={id} data-testid={'tool-item-' + id} onClick={() => navigate(id)}>
          {id}
        </button>
      ))}
    </div>
  ) : null;
}

it('moves focus to Back, restores the group and resets on close', () => {
  const view = render(<Menu open />);

  try {
    const item = (id: string) => view.getByTestId('tool-item-' + id);
    fireEvent.click(item('group-code'));
    expect(document.activeElement).toBe(item('back'));
    fireEvent.click(item('back'));
    expect(document.activeElement).toBe(item('group-code'));
    fireEvent.click(item('group-data'));
    view.rerender(<Menu open={false} />);
    view.rerender(<Menu open />);
    expect(view.queryByTestId('tool-item-back')).toBeNull();
    expect(item('group-data')).toBeTruthy();
  } finally {
    cleanup();
  }
});

it('keeps file matches and exposes unclassified future tools', () => {
  const paths = ['/home/project/output.ts'];
  const rows = groupToolRows([...tools, { ...tools[0], id: 'extra' }], paths, '', '', (k) => k);
  expect(rows.map((item) => item.id)).toContain('extra');
  expect(groupToolRows(tools, paths, 'output', 'code', (k) => k).map((item) => item.id)).toEqual([
    'file:' + paths[0],
    'logs',
  ]);
});
