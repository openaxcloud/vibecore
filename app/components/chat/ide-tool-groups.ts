import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { mobileToolResults, type ToolRow } from './ide-tool-search';

/*
 * Shared by both grouped menus. Keep the daily shortcuts at the root and
 * every other destination one level down, including mobile-only actions.
 */
export const toolGroups = {
  code: ['editor', 'search', 'problems', 'packages', 'locks', 'studio', 'skills', 'extensions'],
  runtime: ['terminal', 'logs', 'ports', 'debugger', 'workflows', 'monitoring'],
  versions: ['git', 'snapshots', 'deployments', 'domains'],
  data: ['database', 'object-storage', 'env', 'secrets'],
  project: ['overview', 'integrations', 'collaborators', 'activity', 'security', 'settings', 'share', 'commands'],
};

type Group = keyof typeof toolGroups;

const icons: Record<Group, string> = {
  code: 'i-ph:code',
  runtime: 'i-ph:terminal-window',
  versions: 'i-ph:git-branch',
  data: 'i-ph:database',
  project: 'i-ph:gear',
};

const groups = Object.keys(toolGroups) as Group[];

const shortcuts = ['agent', 'preview', 'files', 'run'];

const searchOwner: Record<string, string> = {
  console: 'logs',
  output: 'logs',
  sortie: 'logs',
  shell: 'terminal',
  publish: 'deployments',
  publier: 'deployments',
  deployments: 'deployments',
  déploiements: 'deployments',
  deploiements: 'deployments',
  domains: 'domains',
  domaines: 'domains',
};
const row = (id: string, title: string, icon: string, description = ''): ToolRow => ({
  id,
  title,
  icon,
  description,
  section: 'tools',
});

export function groupToolRows(
  items: readonly ToolRow[],
  paths: readonly string[],
  query: string,
  group: string,
  t: (key: string) => string,
): ToolRow[] {
  const needle = query.trim().toLowerCase();

  const all = [
    ...items,
    row('run', t('chat.copy.run_b1b39260'), 'i-ph:play', t('baseChatAst.command.runAppDescription')),
  ];

  const lookup = (id: string) => all.find((item) => item.id === id);

  const pick = (ids: string[]) =>
    ids.flatMap((id) => {
      const item = lookup(id);
      return item ? [{ ...item, section: 'tools' as const }] : [];
    });

  const labels: Record<Group, string> = {
    code: t('chat.groups.code'),
    runtime: t('chat.groups.runtime'),
    versions: t('chat.groups.versions'),
    data: t('chat.groups.dataConfig'),
    project: t('chat.groups.projectConnections'),
  };

  if (needle) {
    const results = mobileToolResults(all, paths, needle);
    const owner = Object.hasOwn(searchOwner, needle) ? searchOwner[needle] : undefined;

    if (owner) {
      return [...results.filter((item) => item.id.startsWith('file:')), ...pick([owner])];
    }

    // Previous category names remain searchable after consolidation.
    const categories = new Map([
      ...groups.map((key) => [labels[key].toLowerCase(), toolGroups[key]] as const),
      ['versions', ['git', 'snapshots']],
      ['code', [...toolGroups.code, 'git', 'snapshots']],
      [labels.code.toLowerCase(), [...toolGroups.code, 'git', 'snapshots']],
      [t('chat.groups.agent').toLowerCase(), ['studio', 'skills']],
      [t('chat.groups.publish').toLowerCase(), ['deployments', 'domains']],
      [t('chat.groups.connections').toLowerCase(), ['integrations', 'extensions']],
      [t('chat.groups.data').toLowerCase(), toolGroups.data],
      [t('chat.groups.project').toLowerCase(), toolGroups.project],
    ]);

    const extra = pick(categories.get(needle) ?? []).filter((item) => !results.some((result) => result.id === item.id));

    return [...results, ...extra];
  }

  const active = groups.find((key) => key === group);

  if (active) {
    const back = row('back', t('chat.copy.back_b52b36b7') + ' · ' + labels[active], 'i-ph:arrow-left');
    return [back, ...pick(toolGroups[active])];
  }

  const sections = groups.map((key) =>
    row(
      'group-' + key,
      labels[key],
      icons[key],
      pick(key === 'versions' ? ['git', 'deployments'] : toolGroups[key])
        .slice(0, 2)
        .map((item) => item.title)
        .join(' · '),
    ),
  );

  const known = new Set([...shortcuts, ...Object.values(toolGroups).flat()]);

  return [...pick(shortcuts), ...sections, ...items.filter((item) => !known.has(item.id))];
}

// Both menus keep their own dialog, Escape handler and focus return to the opener.
export function useToolGroup(open: boolean, dialog: RefObject<HTMLElement | null>) {
  const [group, setGroup] = useState('');
  const focus = useRef('');
  useLayoutEffect(() => {
    if (!open) {
      focus.current = '';
      setGroup('');

      return;
    }

    if (focus.current) {
      const id = focus.current;
      focus.current = '';
      dialog.current?.querySelector<HTMLElement>('[data-testid="tool-item-' + id + '"]')?.focus();
    }
  }, [open, group, dialog]);

  const navigate = useCallback(
    (id: string) => {
      if (id === 'back' && group) {
        focus.current = 'group-' + group;
        setGroup('');

        return true;
      }

      if (id.startsWith('group-') && Object.hasOwn(toolGroups, id.slice(6))) {
        focus.current = 'back';
        setGroup(id.slice(6));

        return true;
      }

      return false;
    },
    [group],
  );

  return { group, navigate };
}
