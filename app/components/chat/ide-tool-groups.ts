import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { mobileToolResults, type ToolRow } from './ide-tool-search';

export const toolGroups: Record<string, string[]> = {
  agent: ['studio', 'skills'],
  code: ['editor', 'search', 'locks', 'problems', 'packages', 'git', 'snapshots'],
  runtime: ['terminal', 'logs', 'ports', 'debugger', 'workflows', 'monitoring'],
  data: ['database', 'object-storage', 'env', 'secrets'],
  connections: ['integrations', 'extensions'],
  publish: ['deployments', 'domains'],
  project: ['overview', 'security', 'activity', 'collaborators', 'settings', 'share', 'commands'],
};

const icons: Record<string, string> = {
  agent: 'i-ph:sparkle',
  code: 'i-ph:code',
  runtime: 'i-ph:terminal-window',
  data: 'i-ph:database',
  connections: 'i-ph:plugs',
  publish: 'i-ph:rocket-launch',
  project: 'i-ph:gear',
};

const shortcuts = ['agent', 'preview', 'files', 'run'];

const searchOwner: Record<string, string> = {
  console: 'logs',
  output: 'logs',
  sortie: 'logs',
  shell: 'terminal',
  publish: 'deployments',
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

  const labels: Record<string, string> = {
    agent: t('chat.groups.agent'),
    code: t('chat.groups.code'),
    runtime: t('chat.groups.runtime'),
    data: t('chat.groups.data'),
    connections: t('chat.groups.connections'),
    publish: t('chat.groups.publish'),
    project: t('chat.groups.project'),
  };

  if (needle) {
    const results = mobileToolResults(all, paths, needle);
    const owner = Object.hasOwn(searchOwner, needle) ? searchOwner[needle] : undefined;

    if (owner) {
      return [...results.filter((item) => item.id.startsWith('file:')), ...pick([owner])];
    }

    const matched = Object.keys(toolGroups).filter(
      (key) => labels[key].toLowerCase() === needle || (key === 'code' && needle === 'code'),
    );

    const extra = pick(matched.flatMap((key) => toolGroups[key])).filter(
      (item) => !results.some((result) => result.id === item.id),
    );

    return [...results, ...extra];
  }

  if (group && Object.hasOwn(toolGroups, group)) {
    const back = row('back', t('chat.copy.back_b52b36b7') + ' · ' + labels[group], 'i-ph:arrow-left');
    return [back, ...pick(toolGroups[group])];
  }

  const sections = Object.entries(toolGroups).map(([key, ids]) =>
    row(
      'group-' + key,
      labels[key],
      icons[key],
      pick(ids)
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
