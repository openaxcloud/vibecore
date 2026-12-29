/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useRef } from 'react';
import { expect, it, vi } from 'vitest';
import { groupToolRows, toolGroups, useToolGroup } from './ide-tool-groups';
import { projectEditorToolList } from './project-editor-tool-catalog';
import { chatEn, chatFr } from '~/lib/i18n/catalogs/chat';
import { IDE_ADDRESSABLE_PANELS, IDE_PANEL_ALIASES } from '~/lib/ide/panel-registry';
import { ECODE_MOBILE_TOOLS } from '~/lib/mobile-ide-tabs';
vi.mock('~/utils/constants', () => ({ WORK_DIR: '/home/project' }));

const tools = ECODE_MOBILE_TOOLS.map((item) => ({ ...item, title: item.id, description: '' }));
const ids = (group = '', query = '') => groupToolRows(tools, [], query, group, (k) => k).map((item) => item.id);

const desktopTools = [
  tools.find((tool) => tool.id === 'agent')!,
  ...projectEditorToolList('search').map(({ id, icon }) => ({
    id,
    icon,
    title: id,
    description: '',
    section: 'tools' as const,
  })),
];

for (const [surface, items, actions] of [
  ['desktop', desktopTools, []],
  ['mobile', tools, ['commands', 'share']],
] as const) {
  for (const [lang, catalog] of [
    ['fr', chatFr],
    ['en', chatEn],
  ] as const) {
    const rows = (group = '', query = '') =>
      groupToolRows(items, [], query, group, (key) => catalog[key as keyof typeof chatEn] ?? key);

    it(`${surface} ${lang} keeps daily shortcuts first and all destinations within one group`, () => {
      const root = rows();
      expect(root.map(({ id }) => id)).toEqual([
        'agent',
        'preview',
        'files',
        'run',
        'group-code',
        'group-runtime',
        'group-versions',
        'group-data',
        'group-project',
      ]);
      expect(root.slice(4).map(({ title }) => title)).toEqual(
        lang === 'fr'
          ? ['Code source', 'Exécution', 'Versions / Publication', 'Données / Configuration', 'Projet / Connexions']
          : ['Code', 'Runtime', 'Versions / Publishing', 'Data / Configuration', 'Project / Connections'],
      );

      expect(root.find(({ id }) => id === 'group-versions')?.description).toBe('git · deployments');

      const leaves = root.slice(4).flatMap(({ id, title }) => {
        const children = rows(id.slice(6));
        expect(children[0].id).toBe('back');

        const members = children.slice(1).map((item) => item.id);
        expect(rows('project', title).map((item) => item.id)).toEqual(expect.arrayContaining(members));

        return members;
      });
      expect(IDE_ADDRESSABLE_PANELS).toHaveLength(31);
      expect(['agent', 'preview', 'files', ...leaves].sort()).toEqual([...IDE_ADDRESSABLE_PANELS, ...actions].sort());
      expect(rows('versions').map(({ id }) => id)).toEqual(['back', 'git', 'snapshots', 'deployments', 'domains']);
    });

    it(`${surface} ${lang} retains historical searches across groups`, () => {
      const results = (query: string) => rows('data', query).map(({ id }) => id);
      expect(Object.keys(IDE_PANEL_ALIASES)).toHaveLength(19);

      for (const [alias, target] of Object.entries(IDE_PANEL_ALIASES)) {
        expect(results(alias)).toContain(alias === 'console' ? 'logs' : target);
      }
      expect(results('Versions')).toEqual(['git', 'snapshots']);
      expect(results(lang === 'fr' ? 'Publier' : 'Publish')).toEqual(['deployments']);
      expect(results(lang === 'fr' ? 'Déploiements' : 'Deployments')).toEqual(['deployments']);
      expect(results(lang === 'fr' ? 'Domaines' : 'Domains')).toEqual(['domains']);
      expect(results('Code')).toEqual(expect.arrayContaining([...toolGroups.code, 'git', 'snapshots']));
      expect(results(catalog['chat.groups.publish'])).toEqual(expect.arrayContaining(['deployments', 'domains']));
      expect(results(catalog['chat.groups.connections'])).toEqual(
        expect.arrayContaining(['integrations', 'extensions']),
      );
      expect(results(catalog['chat.groups.agent'])).toEqual(expect.arrayContaining(['studio', 'skills']));
    });
  }
}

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
